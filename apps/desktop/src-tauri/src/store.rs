use std::{
    collections::HashSet,
    path::{Path, PathBuf},
    sync::Arc,
};

use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::{fs, io::AsyncWriteExt, sync::Mutex};
use ts_rs::TS;
use uuid::Uuid;

use crate::{
    events::{now_rfc3339, spent_tokens, AgentEvent, AgentEventPayload, ApprovalPolicy},
    issues::IssueRef,
    models::{Effort, ModelId},
    session::Harness,
    Fail,
};

/// Driven by [`StatusTracker`](crate::session::StatusTracker). `Completed`
/// means finished *and unread* — the transition back to `Idle` is the user
/// looking at the session, not anything the agent does.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "events.ts")]
#[serde(rename_all = "snake_case")]
pub enum SessionStatus {
    #[default]
    Idle,
    InProgress,
    Completed,
}

#[derive(Debug, Serialize, Deserialize, Clone, TS)]
#[ts(export, export_to = "events.ts")]
#[serde(rename_all = "camelCase")]
pub struct Interruption {
    pub id: String,
    pub reason: String,
    pub message: String,
    pub at: String,
    pub resumed_at: Option<String>,
}

impl Interruption {
    /// A successful send retires only the interruption it observed before submission.
    fn mark_resumed(&mut self, id: &str) -> bool {
        if self.id != id || self.resumed_at.is_some() { return false; }
        self.resumed_at = Some(now_rfc3339());
        true
    }
}

#[derive(Debug, Serialize, Deserialize, Clone, TS)]
#[ts(export, export_to = "events.ts")]
#[serde(rename_all = "camelCase")]
pub struct SessionIndexItem {
    pub session_id: String,
    pub harness: Harness,
    /// Where the agent actually runs. Equals `project_path` for a normal
    /// session; points inside `.claude/worktrees/<name>` for a worktree one.
    #[serde(deserialize_with = "crate::paths::plain")]
    pub cwd: String,
    /// Repo root — the grouping key, so worktree sessions still list under
    /// their project rather than each becoming a project of their own.
    #[serde(deserialize_with = "crate::paths::plain")]
    pub project_path: String,
    /// Where the session's work lands: the branch checked out at creation, then
    /// whichever one off the default branch a turn last ended on. See
    /// [`adopts_branch`].
    pub branch: Option<String>,
    /// `Some` marks this a worktree session; Claude Code names the branch
    /// `worktree-<name>`.
    pub worktree_name: Option<String>,
    /// This session ran in a worktree and that tree has since been deleted, so
    /// `cwd` is the project root it was moved back to. The distinction is what
    /// keeps `branch` above authoritative: the shared checkout's HEAD describes
    /// whatever else is going on in it, not this session's work.
    #[serde(default)]
    pub worktree_removed: bool,
    pub title: String,
    /// The reader renamed this session, so no generated title may replace it —
    /// neither `title.rs`'s nor one a harness sends of its own (grok's
    /// `session_info_update`), either of which can land after the rename.
    ///
    /// `#[serde(default)]`: an entry written before the field reads as unnamed.
    #[serde(default)]
    pub title_locked: bool,
    /// Remembered per session so switching between sessions restores the model
    /// the user last picked instead of resetting to a default.
    #[serde(default)]
    pub model: ModelId,
    /// `None` for models that take no effort flag.
    ///
    /// In memory this is the true level, [`Effort::Ultra`] included. **On disk
    /// it never is** — see [`encode_effort`], which is the only place the two
    /// differ, and [`decode_effort`], which puts it back.
    #[serde(default)]
    pub effort: Option<Effort>,
    /// The real level, spelled as the wire spells it, where [`Self::effort`] on
    /// disk is a stand-in an older build can read. `None` in memory except
    /// where it holds a spelling this build cannot.
    ///
    /// **A `String` and never an `Effort`, which is the whole point of the
    /// field.** Typed as the enum, the next rung a newer build writes here
    /// would fail this build's line and take the index down with it — the
    /// exact failure the pair exists to prevent, reproduced one level up. A
    /// string can hold a level nobody here has heard of, so it is carried back
    /// out untouched rather than parsed.
    ///
    /// Written rather than folded into `unknown` because a field this build
    /// mints has to have a name it agrees with itself about; carried *through*
    /// an older build by `unknown`'s flatten, which is what makes the round
    /// trip lossless. `skip_serializing_if`, so the ordinary entry is byte
    /// identical to what shipped. `ts(skip)` because it is a storage detail —
    /// every reader above the file boundary reads `effort`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(skip)]
    pub effort_above: Option<String>,
    /// Defaulted so entries written before this field read as the CLI's own
    /// default rather than failing the whole index.
    #[serde(default)]
    pub permission_mode: ApprovalPolicy,
    /// Whether the session runs at its harness's faster tier.
    ///
    /// **A bool and not an enum, deliberately.** Every harness with a fast mode
    /// has exactly one of them — Claude Code's `fastMode` flag setting, Codex's
    /// `priority` service tier, fx's `fast_mode` — and a two-valued switch is
    /// the honest shape for all three. A variant is also what an older build
    /// sharing `~/.carbon` cannot spell, which fails the line and reads the whole
    /// index as no sessions at all; `false` is what a bool degrades to there,
    /// which is a session running at ordinary speed and nothing worse.
    ///
    /// `#[serde(default)]` for that same rule: an entry written before this
    /// field reads as off rather than failing.
    #[serde(default)]
    pub fast: bool,
    /// Defaulted so index entries written before this field parse as `Idle`.
    #[serde(default)]
    pub status: SessionStatus,
    /// An instruction, not a record of lineage: the session this one was forked
    /// from, set until the CLI has actually forked. The fork is lazy — copying
    /// this app's own log and index entry is instant, while the CLI's half only
    /// happens on a spawn — so the first send resumes the parent with
    /// `--fork-session` and clears this. Every send after is an ordinary resume.
    ///
    /// Distinct from `parent_session_id` below, which is lineage and permanent:
    /// this one is cleared the moment the CLI carries the fork out.
    #[serde(default)]
    pub fork_from: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[ts(skip)]
    pub handoff_pending: bool,
    /// The id the harness knows this session by, where that is not our own.
    ///
    /// Some agents mint this on launch. For agents that accept a supplied id,
    /// a switch back needs a fresh one to avoid reopening an earlier thread.
    #[serde(default)]
    pub thread_id: Option<String>,
    /// An ACP agent's own permission mode, by the agent's id for it. ACP agents
    /// name their own stances, which `permission_mode`'s closed set cannot.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_mode: Option<String>,
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub agent_config: std::collections::BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pending_agent_config: Option<std::collections::BTreeMap<String, String>>,
    /// The issues this session's work is against, newest link last.
    ///
    /// A list because one session really does carry several — three tags in one
    /// prompt is the case this was built for — and a copy rather than an id,
    /// so the panel's tab and the sidebar's row can be drawn with the tracker
    /// unreachable. `serde(default)` so entries written before the field read
    /// as untagged rather than failing the whole index.
    #[serde(default)]
    pub issues: Vec<IssueRef>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub canvases: Option<Vec<crate::session_canvases::CanvasLink>>,
    /// The session whose agent created this one, for a session created over the
    /// orchestration socket rather than by a person in the composer. `Some` is
    /// also what the depth guard reads: a session that was itself spawned may
    /// not spawn more.
    #[serde(default)]
    pub parent_session_id: Option<String>,
    pub created: String,
    pub modified: String,
    pub archived: bool,
    pub pinned: bool,
    /// Left out of the sidebar and drawn only in its parent's crew — a review
    /// session nobody means to read on its own. `carbon new --hidden` sets it,
    /// the crew row's menu clears it, and detaching clears it too, since a
    /// session with no parent has no crew to be drawn in.
    ///
    /// `#[serde(default)]`: an entry written before the field reads as shown.
    #[serde(default)]
    pub hidden: bool,
    /// Set aside by the reader: started, not wanted now. The sidebar sinks it
    /// to the end of its project and fades it. Any send clears it.
    #[serde(default)]
    pub aside: bool,
    /// When the server sends this session `continue`, RFC3339 — set when a
    /// turn dies on the usage limit, cleared by any send or once it fires. On
    /// the index rather than in memory so a server restart re-arms it
    /// ([`crate::auto_continue::rearm`]).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub continue_at: Option<String>,
    /// The reader cancelled the continue above. Kept beside it rather than
    /// clearing it, so they can turn it back on until the time passes.
    #[serde(default)]
    pub continue_off: bool,
    /// What the session has spent so far — see [`spent_tokens`]. Counted off
    /// the log at each turn's end rather than added to, so a missed write is
    /// put right by the next one. `None` until a turn ends or a startup counts
    /// it; a session with no turns reads the same as one that spent nothing.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub tokens: Option<u64>,
    /// Every key this build does not know, carried through untouched.
    ///
    /// The index is rewritten **whole**, and `INDEX_LOCK` is an in-process
    /// mutex — so two Carbon builds sharing `~/.carbon` do not merely race, they
    /// downgrade each other's schema. The older one round-trips all 200-odd
    /// entries through *its* struct and silently drops every field it cannot
    /// represent. Observed: a released 0.8.2 running beside a dev build erased
    /// `thread_id` from every Codex session moments after it was written, so
    /// resume answered "this session has no Codex thread to resume" for work
    /// that was still perfectly alive.
    ///
    /// A file lock would not have helped — serialized writes drop the field
    /// just as thoroughly. Only keeping the unknown keys does. This is
    /// insurance for the *next* field rather than a cure for that one: it can
    /// only protect a version that carries it, so it must go in before the
    /// field it saves, not after.
    ///
    /// `#[ts(skip)]` because the frontend must never read through it. A field
    /// worth the frontend's attention is worth declaring.
    #[serde(flatten)]
    #[ts(skip)]
    pub unknown: serde_json::Map<String, Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub interruption: Option<Interruption>,
}

/// What crosses the IPC boundary for one session: its index entry plus the
/// replayed event log. Distinct from [`crate::session::Session`], which owns a
/// child process and cannot be serialized.
#[derive(Debug, Serialize, Deserialize, Clone, TS)]
#[ts(export, export_to = "events.ts")]
#[serde(rename_all = "camelCase")]
pub struct SessionSnapshot {
    #[serde(flatten)]
    #[ts(flatten)]
    pub index_item: SessionIndexItem,
    pub events: Vec<AgentEvent>,
    /// Where the log's unread older part ends, when `events` is only its tail.
    pub older_before: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub tail_baseline: Option<TailBaseline>,
}

static INDEX_LOCK: Mutex<()> = Mutex::const_new(());

/// `~/.carbon`, creating it if this is the first run. If `~/.automedon` exists
/// from before the app's rename and `~/.carbon` doesn't yet, the old directory
/// is moved into place so a rename never orphans a user's session history.
///
/// The migration and chmod run once per process: this ran on every persisted
/// event. Subdirectories still `create_dir_all` per call, so one deleted while
/// the app runs comes back on the next write.
pub async fn get_home_app_dir() -> Result<PathBuf> {
    static DIR: tokio::sync::OnceCell<PathBuf> = tokio::sync::OnceCell::const_new();
    DIR.get_or_try_init(make_home_app_dir).await.cloned()
}

/// `CARBON_HOME`, where set: a data directory other than `~/.carbon`. The index is
/// rewritten whole under a per-*process* lock, so two processes sharing one
/// directory lose each other's writes — which is a `carbon-serve` started on a
/// Mac whose app is running. This is what lets the two sit side by side.
///
/// A dev build answers [`dev_home`] where `CARBON_HOME` is unset: its app and
/// its background server are one binary, so both read this and agree with
/// nothing passed between them, and neither touches the real sessions.
pub fn home_override() -> Option<PathBuf> {
    std::env::var_os("CARBON_HOME")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .or_else(|| crate::is_dev().then(dev_home))
}

/// `~/.carbon-dev`, or `~/.carbon-worktrees/<name>` for a build compiled in a
/// worktree. One home is one server, so worktrees sharing one ran whichever
/// build's server started first and never their own code (#495).
fn dev_home() -> PathBuf {
    let home = std::env::home_dir().unwrap_or_default();
    match worktree_name(env!("CARGO_MANIFEST_DIR")) {
        Some(name) => home.join(".carbon-worktrees").join(name),
        None => home.join(".carbon-dev"),
    }
}

/// Where projects, settings and credentials live: the home, except that every
/// worktree's dev build shares `~/.carbon-dev`'s, so a project attached or a
/// login made in one is there in all. Each writer takes
/// [`lock_across_processes`], which is what makes several servers on one
/// file safe. Sessions stay per home, since two servers would resume one
/// conversation at once.
pub async fn config_dir() -> Result<PathBuf> {
    let home = get_home_app_dir().await?;
    if !crate::is_dev() || home != dev_home() {
        return Ok(home);
    }
    let shared = std::env::home_dir().context("could not resolve home directory")?.join(".carbon-dev");
    fs::create_dir_all(&shared).await?;
    restrict_to_owner(&shared).await;
    Ok(shared)
}

/// The `<name>` of a path under `.claude/worktrees/<name>/`, the innermost
/// where worktrees nest.
fn worktree_name(dir: &str) -> Option<&str> {
    let (_, rest) = worktree_parts(dir, true)?;
    rest.split(['/', '\\']).next().filter(|name| !name.is_empty())
}

async fn make_home_app_dir() -> Result<PathBuf> {
    if let Some(path) = home_override() {
        fs::create_dir_all(&path).await?;
        restrict_to_owner(&path).await;
        return Ok(path);
    }

    let home = std::env::home_dir().context("could not resolve home directory")?;
    let path = home.join(".carbon");

    if !fs::try_exists(&path).await.unwrap_or(false) {
        let legacy = home.join(".automedon");
        if fs::try_exists(&legacy).await.unwrap_or(false) {
            fs::rename(&legacy, &path).await?;
        }
    }

    fs::create_dir_all(&path).await?;
    restrict_to_owner(&path).await;

    Ok(path)
}

/// Narrows the app directory to the owner alone.
///
/// Two things depend on it. Everything under here is private by content —
/// transcripts hold whole files the agent read and wrote — and the default
/// `0755` left all of it readable by any other local account.
///
/// It is also the orchestration socket's real authentication boundary.
/// Connecting to a unix socket needs search permission on every directory in
/// its path, so a `0700` parent settles the question *before the socket
/// exists* — where the socket's own mode cannot, since `bind` applies the
/// process umask and a permissive one leaves a window between bind and chmod.
///
/// Best-effort: a directory that cannot be narrowed is worth carrying on with,
/// since the alternative is an app that refuses to start.
async fn restrict_to_owner(path: &PathBuf) {
    #[cfg(unix)]
    let result = {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, std::fs::Permissions::from_mode(0o700)).await
    };
    #[cfg(windows)]
    let result = windows_files::restrict(path);
    if let Err(e) = result {
        eprintln!("[app dir permissions err] {e}");
    }
}

/// `~/.carbon/<name>`, creating it if needed.
pub async fn app_subdir(name: &str) -> Result<PathBuf> {
    let path = get_home_app_dir().await?.join(name);

    fs::create_dir_all(&path)
        .await
        .with_context(|| format!("could not create {}", path.display()))?;

    Ok(path)
}

/// `~/.carbon/sessions`, creating it if needed.
pub async fn get_sessions_dir() -> Result<PathBuf> {
    app_subdir("sessions").await
}

/// `~/.carbon/pi-sessions`, creating it if needed.
pub async fn get_pi_sessions_dir() -> Result<PathBuf> {
    app_subdir("pi-sessions").await
}

/// Where pi writes this session's own transcript.
///
/// pi's resume handle is the *file*, not an id it adopts: it mints its own
/// session id and reports it back, so the path is the one thing Carbon gets to
/// choose and the one thing a resume needs. Its own directory rather than
/// beside Carbon's `<id>.jsonl` logs, because two unrelated formats under one
/// name pattern can only be told apart by whoever remembers the difference.
pub async fn pi_session_file(session_id: &str) -> Result<PathBuf> {
    let dir = get_pi_sessions_dir().await?;
    // Keep each visit to pi under the Carbon id so deletion can remove every transcript.
    if let Some(thread) = get_session_index_item(session_id).await?
        .filter(|item| item.harness == Harness::Pi)
        .and_then(|item| item.thread_id)
    {
        let folder = dir.join(Uuid::parse_str(session_id)?.to_string());
        fs::create_dir_all(&folder).await?;
        return Ok(folder.join(format!("{}.jsonl", Uuid::parse_str(&thread)?)));
    }
    Ok(dir.join(format!("{session_id}.jsonl")))
}

/// Copies pi's transcript onto a fork's own path, which for pi *is* the fork.
///
/// pi's resume handle is the file, so a fork spawned on this copy opens holding
/// the whole conversation and needs no CLI-side step at all — verified live: pi
/// on a copied file reports the new path, counts the parent's messages and
/// quotes its first prompt back.
///
/// The copy keeps pi's own session id inside it, so two files name one pi
/// session. That collides with nothing: pi's id is not an address anything here
/// uses — Carbon's own id is — and pi reports the *file* as what it resumed.
///
/// A source that cannot be read is a failure, and the caller decides whether
/// that matters: only a pi session has a transcript, so the fork path calls
/// this for pi alone.
///
/// Probing first and answering "nothing to do" was the first shape, and it was
/// wrong in the one case worth catching. A pi parent whose file is missing or
/// unreadable would fork into a session showing the parent's whole conversation
/// on screen over an empty pi context: it reads as a working fork and answers
/// as a blank one.
pub async fn copy_pi_session_file(from: &str, to: &str) -> Result<()> {
    let source = pi_session_file(from).await?;
    let destination = pi_session_file(to).await?;
    fs::copy(&source, &destination)
        .await
        .with_context(|| format!("could not copy {}", source.display()))?;

    Ok(())
}

/// Removes pi's transcript for a session being deleted.
///
/// A second file per session, so a second thing to delete — without this a
/// deleted pi session leaves its whole conversation on disk under
/// `~/.carbon/pi-sessions/`, which is every file the agent read and wrote in it.
/// Nothing would ever read it again, since the index entry naming it is gone.
///
/// A missing file is success, not an error: every non-pi session has none, and
/// so does a pi session whose child never started.
pub async fn delete_pi_session_file(session_id: &str) -> Result<()> {
    let dir = get_pi_sessions_dir().await?;
    if let Ok(id) = Uuid::parse_str(session_id) {
        match fs::remove_dir_all(dir.join(id.to_string())).await {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(e.into()),
        }
    }
    let path = dir.join(format!("{session_id}.jsonl"));
    match fs::remove_file(&path).await {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e).with_context(|| format!("could not delete {}", path.display())),
    }
}

/// Reads and parses `index.json`. Missing or empty file reads as no sessions,
/// not an error.
pub async fn read_index() -> Result<Vec<SessionIndexItem>> {
    Ok(cached_index().await?.as_ref().clone())
}

/// One version of `index.json`. Every write lands by rename, so each is a new
/// inode; mtime and length also catch the file edited in place.
#[derive(Debug, Clone, Copy, PartialEq)]
struct IndexStamp {
    dev: u64,
    ino: u64,
    mtime: std::time::SystemTime,
    len: u64,
}

impl IndexStamp {
    /// Read identity and metadata from the same open object on Windows.
    async fn of(path: &Path) -> Option<Self> {
        #[cfg(unix)]
        let (meta, (dev, ino)) = {
            let meta = fs::metadata(path).await.ok()?;
            let identity = metadata_identity(&meta);
            (meta, identity)
        };
        #[cfg(windows)]
        let (meta, (dev, ino)) = {
            let file = fs::File::open(path).await.ok()?.into_std().await;
            let identity = file_identity(&file).ok()?;
            (file.metadata().ok()?, identity)
        };
        Some(Self {
            dev,
            ino,
            mtime: meta.modified().ok()?,
            len: meta.len(),
        })
    }
}

/// The index as last read or written, beside the stamp of the file it came from.
static INDEX_CACHE: std::sync::Mutex<Option<(IndexStamp, Arc<Vec<SessionIndexItem>>)>> =
    std::sync::Mutex::new(None);

/// The parsed index, from memory while the file has not moved.
///
/// **A cache of the file, never the truth in its place.** A second Carbon build
/// sharing `~/.carbon` writes this file too, and a copy that ignored its writes
/// would erase them on the next whole-file rewrite here. So every read still
/// asks the file — one `stat` — and parses only when it changed, which is what
/// a parse per `get_session_index_item` used to cost on every send and status
/// change (~600 entries, 370KB).
pub(crate) async fn cached_index() -> Result<Arc<Vec<SessionIndexItem>>> {
    cached_index_at(&get_sessions_dir().await?.join("index.json")).await
}

async fn cached_index_at(path: &Path) -> Result<Arc<Vec<SessionIndexItem>>> {
    // Stamped before the read, so a file replaced between the two is cached
    // under the older stamp — which costs a re-read, never a stale answer.
    let stamp = IndexStamp::of(path).await;
    if let Some(stamp) = stamp {
        if let Some((cached, items)) = &*INDEX_CACHE.lock().unwrap() {
            if *cached == stamp {
                return Ok(items.clone());
            }
        }
    }

    let mut items: Vec<SessionIndexItem> = read_json(path).await?;
    // The one place the on-disk spelling of effort becomes the real one; every
    // reader above this reads `effort` and nothing else.
    items.iter_mut().for_each(decode_effort);
    let items = Arc::new(items);

    if let Some(stamp) = stamp {
        *INDEX_CACHE.lock().unwrap() = Some((stamp, items.clone()));
    }
    Ok(items)
}

/// One JSON file, read whole. A missing or blank file is the default — the
/// convention every file under `~/.carbon` shares, since "nothing written yet"
/// is the ordinary state on a fresh install and never an error.
pub async fn read_json<T: serde::de::DeserializeOwned + Default>(path: &Path) -> Result<T> {
    let contents = match fs::read_to_string(path).await {
        Ok(v) => v,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(T::default()),
        Err(e) => return Err(e).with_context(|| format!("could not open {}", path.display())),
    };

    if contents.trim().is_empty() {
        return Ok(T::default());
    }

    serde_json::from_str(&contents).with_context(|| format!("could not parse {}", path.display()))
}

/// An exclusive OS lock on `<config_dir>/<name>.lock`, held until the file is
/// dropped. On a Mac the app and its background server both rewrite
/// `settings.json` and `credentials.json` whole, as does every worktree's dev
/// server, and a process-local mutex orders none of them against another. `None` where the lock cannot be had,
/// which is the old risk of a lost write rather than a refused one.
pub async fn lock_across_processes(name: &str) -> Option<std::fs::File> {
    let path = config_dir().await.ok()?.join(format!("{name}.lock"));
    tokio::task::spawn_blocking(move || {
        lock_file(&path).ok()
    })
    .await
    .ok()
    .flatten()
}

/// Reparse points include junctions, which must not pass a no-link directory check.
pub(crate) fn is_link(meta: &std::fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        meta.file_attributes()
            & windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT
            != 0
    }
    #[cfg(not(windows))]
    {
        meta.file_type().is_symlink()
    }
}

#[cfg(unix)]
fn metadata_identity(meta: &std::fs::Metadata) -> (u64, u64) {
    use std::os::unix::fs::MetadataExt;
    (meta.dev(), meta.ino())
}

/// Identity comes from the open handle, so appends stay cached and replacements invalidate it.
pub(crate) fn file_identity(file: &std::fs::File) -> std::io::Result<(u64, u64)> {
    #[cfg(unix)]
    {
        Ok(metadata_identity(&file.metadata()?))
    }
    #[cfg(windows)]
    {
        windows_files::file_identity(file).map(|(volume, id)| (u64::from(volume), id))
    }
}

/// A new file starts private, before any credential bytes reach disk.
pub(crate) fn create_private_file(path: &Path) -> std::io::Result<std::fs::File> {
    #[cfg(windows)]
    {
        windows_files::create_private(path)
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(path)
    }
}

/// Open one regular file without following its final link or blocking on a FIFO.
pub(crate) fn open_regular_nofollow(path: &Path) -> std::io::Result<std::fs::File> {
    #[cfg(windows)]
    let file = windows_files::open_read(path)?;
    #[cfg(unix)]
    let file = {
        use std::os::unix::fs::OpenOptionsExt;
        std::fs::OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(path)?
    };
    let meta = file.metadata()?;
    if !meta.is_file() || is_link(&meta) {
        return Err(std::io::Error::other("Expected a regular file, not a link"));
    }
    Ok(file)
}

/// The file owns the OS lock, so closing it also releases a crashed writer's lock.
pub(crate) fn lock_file(path: &Path) -> std::io::Result<std::fs::File> {
    let mut options = std::fs::OpenOptions::new();
    options.read(true).write(true).create(true).truncate(false);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT);
    }
    let file = options.open(path)?;
    let meta = file.metadata()?;
    if !meta.is_file() || is_link(&meta) {
        return Err(std::io::Error::other("Lock must be a regular file"));
    }
    file.lock()?;
    Ok(file)
}

#[cfg(windows)]
pub(crate) mod windows_files {
    use std::{
        fs::File,
        io,
        mem::size_of,
        os::windows::{
            ffi::OsStrExt,
            io::{AsRawHandle, FromRawHandle, OwnedHandle},
        },
        path::Path,
        ptr,
    };
    use windows_sys::Win32::{
        Foundation::{LocalFree, GENERIC_READ, GENERIC_WRITE, INVALID_HANDLE_VALUE},
        Security::{
            Authorization::{
                ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW,
            },
            GetTokenInformation, SetFileSecurityW, TokenUser, DACL_SECURITY_INFORMATION,
            PROTECTED_DACL_SECURITY_INFORMATION, SECURITY_ATTRIBUTES, TOKEN_QUERY, TOKEN_USER,
        },
        Storage::FileSystem::*,
        System::{
            Threading::{GetCurrentProcess, OpenProcessToken},
            IO::DeviceIoControl,
        },
    };

    /// Expand DOS and UNC paths before native calls so long paths keep their UTF-16 spelling.
    fn wide(path: &Path) -> io::Result<Vec<u16>> {
        let path = std::path::absolute(path)?;
        let native: Vec<u16> = path
            .as_os_str()
            .encode_wide()
            .map(|unit| {
                if unit == b'/' as u16 {
                    b'\\' as u16
                } else {
                    unit
                }
            })
            .collect();
        let mut wide: Vec<u16> = if native.starts_with(&[92, 92, 63, 92]) {
            native
        } else if native.starts_with(&[92, 92]) {
            r"\\?\UNC\"
                .encode_utf16()
                .chain(native.into_iter().skip(2))
                .collect()
        } else {
            r"\\?\".encode_utf16().chain(native).collect()
        };
        if wide.contains(&0) {
            return Err(io::Error::other("Path contains NUL"));
        }
        wide.push(0);
        Ok(wide)
    }

    struct Descriptor(*mut core::ffi::c_void);
    impl Drop for Descriptor {
        fn drop(&mut self) {
            unsafe {
                LocalFree(self.0);
            }
        }
    }
    impl Descriptor {
        /// The token's default owner can be Administrators; grant the process user alone.
        fn new() -> io::Result<Self> {
            unsafe {
                let mut token = ptr::null_mut();
                if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
                    return Err(io::Error::last_os_error());
                }
                let token = OwnedHandle::from_raw_handle(token);
                let mut size = 0;
                GetTokenInformation(
                    token.as_raw_handle(),
                    TokenUser,
                    ptr::null_mut(),
                    0,
                    &mut size,
                );
                let mut buffer = vec![0usize; (size as usize).div_ceil(size_of::<usize>())];
                if GetTokenInformation(
                    token.as_raw_handle(),
                    TokenUser,
                    buffer.as_mut_ptr().cast(),
                    size,
                    &mut size,
                ) == 0
                {
                    return Err(io::Error::last_os_error());
                }
                let user = &*buffer.as_ptr().cast::<TOKEN_USER>();
                let mut sid = ptr::null_mut();
                if ConvertSidToStringSidW(user.User.Sid, &mut sid) == 0 {
                    return Err(io::Error::last_os_error());
                }
                let sid_alloc = Descriptor(sid.cast());
                let mut len = 0;
                while *sid.add(len) != 0 {
                    len += 1;
                }
                let sid = String::from_utf16_lossy(std::slice::from_raw_parts(sid, len));
                drop(sid_alloc);
                let sddl: Vec<u16> = format!("D:P(A;OICI;FA;;;{sid})")
                    .encode_utf16()
                    .chain(Some(0))
                    .collect();
                let mut descriptor = ptr::null_mut();
                if ConvertStringSecurityDescriptorToSecurityDescriptorW(
                    sddl.as_ptr(),
                    1,
                    &mut descriptor,
                    ptr::null_mut(),
                ) == 0
                {
                    return Err(io::Error::last_os_error());
                }
                Ok(Self(descriptor))
            }
        }
    }

    /// Attach security at creation and let File own the resulting handle.
    fn open(
        path: &Path,
        access: u32,
        share: u32,
        disposition: u32,
        flags: u32,
        private: bool,
    ) -> io::Result<File> {
        let path = wide(path)?;
        let descriptor = private.then(Descriptor::new).transpose()?;
        let attrs = SECURITY_ATTRIBUTES {
            nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: descriptor.as_ref().map_or(ptr::null_mut(), |d| d.0),
            bInheritHandle: 0,
        };
        let handle = unsafe {
            CreateFileW(
                path.as_ptr(),
                access,
                share,
                if private { &attrs } else { ptr::null() },
                disposition,
                flags,
                ptr::null_mut(),
            )
        };
        if handle == INVALID_HANDLE_VALUE {
            return Err(io::Error::last_os_error());
        }
        Ok(unsafe { File::from_raw_handle(handle) })
    }

    /// Inheritable user-only DACL protects every child beneath Carbon's data directory.
    pub(crate) fn restrict(path: &Path) -> io::Result<()> {
        let descriptor = Descriptor::new()?;
        let path = wide(path)?;
        if unsafe {
            SetFileSecurityW(
                path.as_ptr(),
                DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
                descriptor.0,
            )
        } == 0
        {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }

    /// CREATE_NEW refuses existing files, including links, before applying the private DACL.
    pub(crate) fn create_private(path: &Path) -> io::Result<File> {
        open(
            path,
            GENERIC_WRITE,
            FILE_SHARE_READ,
            CREATE_NEW,
            FILE_FLAG_OPEN_REPARSE_POINT,
            true,
        )
    }

    /// Read attributes from the opened reparse point instead of following its target.
    pub(crate) fn open_read(path: &Path) -> io::Result<File> {
        open(
            path,
            GENERIC_READ,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            OPEN_EXISTING,
            FILE_FLAG_OPEN_REPARSE_POINT,
            false,
        )
    }

    /// Denying write and delete sharing pins a directory against rename and reparse retargeting.
    pub(crate) fn pin_directory(path: &Path) -> io::Result<File> {
        pin(path, FILE_SHARE_READ)
    }

    /// Moving a staged file into the directory needs write sharing on its parent.
    pub(crate) fn pin_for_replace(path: &Path) -> io::Result<File> {
        pin(path, FILE_SHARE_READ | FILE_SHARE_WRITE)
    }

    fn pin(path: &Path, share: u32) -> io::Result<File> {
        // Attribute-only handles don't participate in Windows share checks.
        let file = open(
            path,
            FILE_READ_ATTRIBUTES | FILE_TRAVERSE,
            share,
            OPEN_EXISTING,
            FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS,
            false,
        )?;
        let meta = file.metadata()?;
        if !meta.is_dir() || super::is_link(&meta) {
            return Err(io::Error::new(
                io::ErrorKind::NotADirectory,
                "Expected a real directory, not a junction or symlink",
            ));
        }
        Ok(file)
    }

    /// Keep a rollback handle so cleanup deletes this file even if somebody changes its name.
    pub(crate) fn create_media(path: &Path) -> io::Result<File> {
        open(
            path,
            GENERIC_WRITE | DELETE,
            FILE_SHARE_READ,
            CREATE_NEW,
            FILE_FLAG_OPEN_REPARSE_POINT,
            true,
        )
    }

    /// Mark the opened file for deletion; never resolve its name a second time.
    pub(crate) fn delete_open(file: &File) -> io::Result<()> {
        let info = FILE_DISPOSITION_INFO { DeleteFile: true };
        if unsafe {
            SetFileInformationByHandle(
                file.as_raw_handle(),
                FileDispositionInfo,
                (&info as *const FILE_DISPOSITION_INFO).cast(),
                size_of::<FILE_DISPOSITION_INFO>() as u32,
            )
        } == 0
        {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }

    /// File IDs distinguish aliases without treating two different case-sensitive files as equal.
    pub(crate) fn identity(path: &Path) -> io::Result<(u32, u64)> {
        let file = open(
            path,
            FILE_READ_ATTRIBUTES,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            OPEN_EXISTING,
            FILE_FLAG_BACKUP_SEMANTICS,
            false,
        )?;
        file_identity(&file)
    }

    /// Read the ID from the same handle that supplies the file bytes.
    pub(crate) fn file_identity(file: &File) -> io::Result<(u32, u64)> {
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok((
            info.dwVolumeSerialNumber,
            (u64::from(info.nFileIndexHigh) << 32) | u64::from(info.nFileIndexLow),
        ))
    }

    #[cfg(test)]
    #[test]
    fn private_file_dacl_is_protected_and_has_one_user_entry() {
        use windows_sys::Win32::Security::{
            GetFileSecurityW, GetSecurityDescriptorControl, GetSecurityDescriptorDacl,
            SE_DACL_PROTECTED,
        };
        let path =
            std::env::temp_dir().join(format!("carbon-private-acl-{}", uuid::Uuid::now_v7()));
        drop(create_private(&path).unwrap());
        let native = wide(&path).unwrap();
        unsafe {
            let mut size = 0;
            GetFileSecurityW(
                native.as_ptr(),
                DACL_SECURITY_INFORMATION,
                ptr::null_mut(),
                0,
                &mut size,
            );
            let mut buffer = vec![0usize; (size as usize).div_ceil(size_of::<usize>())];
            let descriptor = buffer.as_mut_ptr().cast();
            assert_ne!(
                GetFileSecurityW(
                    native.as_ptr(),
                    DACL_SECURITY_INFORMATION,
                    descriptor,
                    size,
                    &mut size
                ),
                0
            );
            let mut control = 0;
            let mut revision = 0;
            assert_ne!(
                GetSecurityDescriptorControl(descriptor, &mut control, &mut revision),
                0
            );
            assert_ne!(control & SE_DACL_PROTECTED, 0);
            let mut present = 0;
            let mut defaulted = 0;
            let mut acl = ptr::null_mut();
            assert_ne!(
                GetSecurityDescriptorDacl(descriptor, &mut present, &mut acl, &mut defaulted),
                0
            );
            assert_ne!(present, 0);
            assert!(!acl.is_null());
            assert_eq!((*acl).AceCount, 1);
        }
        std::fs::remove_file(path).unwrap();
    }

    /// The kernel refuses an occupied destination without a check-then-rename race.
    pub(crate) fn rename_exclusive(from: &Path, to: &Path) -> io::Result<()> {
        move_file(from, to, 0)
    }

    /// Keep a private file's replacement durable without opening its directory as a file.
    pub(crate) fn replace(from: &Path, to: &Path) -> io::Result<()> {
        move_file(from, to, MOVEFILE_REPLACE_EXISTING)
    }

    fn move_file(from: &Path, to: &Path, flags: u32) -> io::Result<()> {
        let from = wide(from)?;
        let to = wide(to)?;
        let flags = flags | MOVEFILE_WRITE_THROUGH;
        if unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), flags) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }

    /// Junctions share skill directories for standard users without Developer Mode or symlink privilege.
    pub(crate) fn junction(link: &Path, target: &Path) -> io::Result<()> {
        let target = std::fs::canonicalize(target)?;
        let native = wide(&target)?;
        let target = &native[4..native.len() - 1];
        let substitute: Vec<u16> = r"\??\"
            .encode_utf16()
            .chain(target.iter().copied())
            .collect();
        let print: Vec<u16> = if target.starts_with(&[85, 78, 67, 92]) {
            [92, 92]
                .into_iter()
                .chain(target.iter().skip(4).copied())
                .collect()
        } else {
            target.to_vec()
        };
        let data_len = 8 + (substitute.len() + print.len() + 2) * 2;
        if data_len > 16 * 1024 - 8 {
            return Err(io::Error::other("Junction target is too long"));
        }
        let mut buffer = Vec::with_capacity(data_len + 8);
        buffer.extend_from_slice(&0xa0000003u32.to_le_bytes());
        buffer.extend_from_slice(&(data_len as u16).to_le_bytes());
        buffer.extend_from_slice(&0u16.to_le_bytes());
        for value in [
            0,
            substitute.len() * 2,
            (substitute.len() + 1) * 2,
            print.len() * 2,
        ] {
            buffer.extend_from_slice(&(value as u16).to_le_bytes());
        }
        for unit in substitute
            .into_iter()
            .chain(Some(0))
            .chain(print)
            .chain(Some(0))
        {
            buffer.extend_from_slice(&unit.to_le_bytes());
        }
        std::fs::create_dir(link)?;
        let result = (|| {
            const FSCTL_SET_REPARSE_POINT: u32 = 0x900a4;
            let file = open(
                link,
                GENERIC_WRITE,
                0,
                OPEN_EXISTING,
                FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS,
                false,
            )?;
            let mut returned = 0;
            if unsafe {
                DeviceIoControl(
                    file.as_raw_handle(),
                    FSCTL_SET_REPARSE_POINT,
                    buffer.as_ptr().cast(),
                    buffer.len() as u32,
                    ptr::null_mut(),
                    0,
                    &mut returned,
                    ptr::null_mut(),
                )
            } == 0
            {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        })();
        if result.is_err() {
            let _ = std::fs::remove_dir(link);
        }
        result
    }
}

/// [`write_atomic`] for a file holding a credential: the temp file is created
/// at `0600` on Unix or with a protected user-only DACL on Windows, so no
/// credential bytes reach a public file. `create_new` on a fresh name, since a leftover could be somebody
/// else's at whatever mode they chose. Synchronous so pi's store can call it
/// under a std lock; the files are a few hundred bytes.
pub fn write_private_atomic(path: &Path, contents: &[u8]) -> std::io::Result<()> {
    write_private_atomic_from(path, contents)
}

/// Windows needs write-through on the move itself in place of a directory fsync.
pub(crate) fn replace_file(from: &Path, to: &Path) -> std::io::Result<()> {
    #[cfg(windows)]
    return windows_files::replace(from, to);
    #[cfg(not(windows))]
    std::fs::rename(from, to)
}

/// Streams a file into the same private temp-and-rename operation used for in-memory data.
pub(crate) fn write_private_atomic_from(
    path: &Path,
    mut source: impl std::io::Read,
) -> std::io::Result<()> {
    let mut name = path.file_name().unwrap_or_default().to_os_string();
    name.push(format!(".carbon-{}", uuid::Uuid::now_v7()));
    let tmp = path.with_file_name(name);

    let written = create_private_file(&tmp)
        .and_then(|mut file| {
            std::io::copy(&mut source, &mut file)?;
            file.sync_all()
        })
        .and_then(|()| replace_file(&tmp, path));

    if written.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    written
}

/// Rewrites a file whole, landing via write-temp + `rename` so a reader never
/// sees a torn file: the index parses as one `Vec`, and a half-written one
/// reads as no sessions at all.
pub async fn write_atomic(path: &Path, contents: impl AsRef<[u8]>) -> Result<()> {
    write_atomic_stamped(path, contents).await.map(|_| ())
}

/// [`write_atomic`], answering with the stamp of the file it put in place. Read
/// off the temp file before the rename, which keeps inode and mtime: stamping
/// the path afterwards could stamp another build's write that landed between.
async fn write_atomic_stamped(path: &Path, contents: impl AsRef<[u8]>) -> Result<Option<IndexStamp>> {
    let tmp = path.with_extension("json.tmp");

    fs::write(&tmp, contents)
        .await
        .with_context(|| format!("could not write {}", tmp.display()))?;
    let stamp = IndexStamp::of(&tmp).await;

    if let Err(e) = fs::rename(&tmp, path).await {
        // Or the next write inherits a stale temp file it never wrote.
        let _ = fs::remove_file(&tmp).await;
        return Err(e).with_context(|| format!("could not replace {}", path.display()));
    }

    Ok(stamp)
}

/// The index filtered to one side of `archived` — the sidebar shows exactly one
/// of the two at a time, so a parameter keeps it to one function rather than a
/// pair that would drift.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn list_session_index_items(
    archived: bool,
) -> Result<Vec<SessionIndexItem>, Fail> {
    let items = cached_index().await?;
    Ok(items.iter().filter(|i| i.archived == archived).cloned().collect())
}

/// The repo root for an entry whose `cwd` is gone, or `None` where none of the
/// candidates is on disk.
///
/// **A managed worktree is never the answer, even where it is the recorded
/// project and still on disk.** `carbon new` used to record the *caller's* own
/// worktree as the project, and that caller is usually a live session — so
/// taking `project_path` at its word would move this session into another
/// session's checkout, which is the one thing a worktree per session exists to
/// prevent. The repo above it is tried first for that reason, and the recorded
/// project only where it names no worktree at all.
///
/// `None` is the important answer: a project on an unmounted drive reads
/// exactly like a deleted one from here, and rewriting it would move the
/// session to a directory the reader never chose. Leaving it alone costs the
/// PR tab until the drive is back.
fn surviving_root(item: &SessionIndexItem, dir_exists: impl Fn(&str) -> bool) -> Option<String> {
    [
        worktree_root_of(&item.project_path),
        Some(item.project_path.as_str()),
        worktree_root_of(&item.cwd),
    ]
    .into_iter()
    .flatten()
    .find(|root| dir_exists(root))
    .map(str::to_string)
}

/// The project root a session belongs to, which is **never a worktree Carbon
/// manages**: an entry filed under one is a mis-filed record, since `carbon new`
/// used to record the caller's own tree as the new session's project.
///
/// Both places that move a session out of its worktree need this — the backfill
/// below and [`relocate_session_to_project`], which is Carbon's own delete. The
/// delete had it wrong and the backfill could not heal it: it rewrote `cwd` to
/// `project_path` unconditionally, and the result *exists*, so the pass that
/// repairs a missing `cwd` never looks at it again.
fn project_root_of(project_path: &str) -> &str {
    worktree_root_of(project_path).unwrap_or(project_path)
}

/// The project a `<project>/.claude/worktrees/<name>` path belongs to, or
/// `None` where the path is not a worktree **Carbon manages**.
///
/// `<name>` has to be a *direct* child, which is the same reading
/// `git::is_managed_worktree` takes before it deletes one, and for the
/// same reason: that shape is what `claude -w` and `create_worktree` mint, and
/// nothing else here is ours to reason about. Without it a repository that
/// merely sits somewhere below a `.claude/worktrees/` segment would be read as
/// a worktree and a session in it moved to an ancestor that is not its repo.
///
/// Split on the first occurrence, so the outermost repo is the answer for a
/// tree made inside a tree — where the nested path is then no direct child of
/// it and answers `None`, which is right: the entry's recorded project is what
/// names the repo in that case, and it is tried first anyway.
fn worktree_root_of(path: &str) -> Option<&str> {
    let (root, name) = worktree_parts(path, false)?;
    let name = name.trim_end_matches(['/', '\\']);
    (!name.is_empty() && !name.contains(['/', '\\'])).then_some(root)
}

/// Accept native and Git separator spellings without losing the original path.
pub(crate) fn worktree_parts(path: &str, innermost: bool) -> Option<(&str, &str)> {
    let normalized = path.replace('\\', "/");
    #[cfg(windows)]
    let normalized = normalized.to_ascii_lowercase();
    let marker = "/.claude/worktrees/";
    let at = if innermost { normalized.rfind(marker) } else { normalized.find(marker) }?;
    Some((&path[..at], &path[at + marker.len()..]))
}

impl SessionIndexItem {
    pub(crate) fn needs_checkout_setup(&self) -> bool {
        self.handoff_pending && self.thread_id.is_none()
    }

    pub(crate) fn needs_worktree_setup(&self) -> bool {
        self.worktree_name.is_some() && self.needs_checkout_setup()
    }

    pub(crate) fn native_id(&self) -> &str {
        self.thread_id.as_deref().unwrap_or(&self.session_id)
    }

    pub(crate) fn change_agent(&mut self, harness: Harness, model: ModelId, effort: Option<Effort>, mode: ApprovalPolicy, fast: bool) {
        self.harness = harness;
        self.model = model;
        self.effort = effort;
        self.permission_mode = mode;
        self.fast = fast;
        self.agent_mode = None;
        self.agent_config.clear();
        self.pending_agent_config = None;
        self.handoff_pending = true;
        self.thread_id = matches!(harness, Harness::ClaudeCode | Harness::Pi | Harness::Grok)
            .then(|| Uuid::now_v7().to_string());
    }

    /// Everything the index needs is known when the first prompt is sent, so a
    /// session appears in the list even if its process fails to start.
    pub fn new(
        session_id: &str,
        harness: Harness,
        cwd: &str,
        project_path: &str,
        worktree_name: Option<&str>,
        branch: Option<&str>,
        first_prompt: &str,
        model: ModelId,
        effort: Option<Effort>,
        permission_mode: ApprovalPolicy,
        fast: bool,
        parent_session_id: Option<&str>,
    ) -> Self {
        let now = now_rfc3339();

        Self {
            session_id: session_id.to_string(),
            harness,
            // Nothing has spawned yet, so no harness has minted anything. A
            // Codex session fills this when `thread/start` answers.
            thread_id: None,
            agent_mode: None,
            agent_config: Default::default(),
            pending_agent_config: None,
            cwd: cwd.to_string(),
            project_path: project_path.to_string(),
            // A worktree's branch is the CLI's to name, so it's derived rather
            // than read; everything else records the branch actually checked out.
            branch: match worktree_name {
                Some(name) => Some(crate::git::worktree_branch(name)),
                None => branch.map(str::to_string),
            },
            worktree_name: worktree_name.map(str::to_string),
            worktree_removed: false,
            title: title_from_prompt(first_prompt),
            title_locked: false,
            model,
            effort,
            // Never set in memory; `encode_effort` mints it on the way to disk.
            effort_above: None,
            permission_mode,
            fast,
            status: SessionStatus::default(),
            interruption: None,
            issues: Vec::new(),
            canvases: None,
            fork_from: None,
            handoff_pending: false,
            parent_session_id: parent_session_id.map(str::to_string),
            created: now.clone(),
            modified: now,
            archived: false,
            pinned: false,
            hidden: false,
            aside: false,
            continue_at: None,
            continue_off: false,
            tokens: None,
            unknown: Default::default(),
        }
    }

    /// Takes a generated title unless the reader has named this session.
    pub fn take_generated_title(&mut self, title: &str) -> bool {
        if !self.title_locked {
            self.title = title.to_string();
        }
        !self.title_locked
    }

    /// The entry for a fork of `self`. Everything deciding *how* the agent runs
    /// is inherited, since a fork continues the same conversation; everything
    /// describing this session's own history starts fresh.
    ///
    /// `worktree_name` is what the two fork flavours differ on. Forking in place
    /// leaves it `None` even when the parent is a worktree session: the field
    /// means "this session owns that tree", and settling or deleting the fork
    /// would otherwise pull the directory out from under the parent still
    /// working in it. `cwd` and `branch` are inherited either way, so the fork
    /// still runs in the parent's tree and its PR tab still finds the branch.
    pub fn fork(&self, session_id: &str, worktree_name: Option<&str>) -> Self {
        let now = now_rfc3339();

        Self {
            session_id: session_id.to_string(),
            harness: self.harness,
            // Deliberately not inherited. A fork is a new conversation on the
            // harness's side too — `thread/fork` mints its own id — so carrying
            // the parent's here would make the fork's first send resume the
            // parent's thread and write into the conversation it copied.
            thread_id: None,
            agent_mode: None,
            agent_config: Default::default(),
            pending_agent_config: None,
            cwd: match worktree_name {
                Some(name) => worktree_path(&self.project_path, name),
                None => self.cwd.clone(),
            },
            project_path: self.project_path.clone(),
            branch: match worktree_name {
                Some(name) => Some(crate::git::worktree_branch(name)),
                None => self.branch.clone(),
            },
            worktree_name: worktree_name.map(str::to_string),
            // Inherited, because this decides whether the recorded `branch` or
            // git's own HEAD is believed. A fork in place of a session whose
            // tree was removed sits in the shared checkout exactly as its parent
            // does, so HEAD there names whatever else is going on in it — the
            // same reason the parent carries the flag. A fork into a new tree
            // has one of its own and reads HEAD straight.
            worktree_removed: worktree_name.is_none() && self.worktree_removed,
            title: fork_title(&self.title),
            // Inherited: a name the reader gave the conversation still names it.
            title_locked: self.title_locked,
            model: self.model.clone(),
            effort: self.effort,
            // Never set in memory; `encode_effort` mints it on the way to disk.
            effort_above: None,
            permission_mode: self.permission_mode,
            // Inherited like the rest of how the agent runs. fx is the one that
            // cannot honour it — its fast mode is stamped on the fx session at
            // creation — but a fork there makes a *new* fx session, so the
            // inherited value is the one it is created with.
            fast: self.fast,
            status: SessionStatus::default(),
            interruption: None,
            // Inherited: a fork continues the same conversation, so it is
            // against the same work. Tagging one afterwards leaves the other
            // alone — the copy is a session, not a view of its source.
            issues: self.issues.clone(),
            canvases: self.canvases.clone(),
            // Two facts in one field, and the second is why every fork sets
            // it whatever its harness. It is an *instruction* only where the
            // fork has a CLI half — Claude Code's conversation is forked lazily
            // on the first send — and `send_msg` filters it on `fork_needs_cli`
            // before any spawn reads it that way. It is also the only record
            // that this fork has not spawned yet, which is what tells `send_msg`
            // that a worktree fork's directory still has to be made, and what
            // gets cleared once it has.
            fork_from: Some(self.session_id.clone()),
            handoff_pending: false,
            // Inherited, so the copy sits exactly where the original does: the
            // sidebar draws it beside its source under the same parent, not
            // under its source, and the orchestration depth cap counts it at the
            // same depth. A fork that reset this to `None` would surface at the
            // top level and be free to spawn where the session it copied was
            // not — a depth cap a copy could walk around. Detach is the way out
            // for anyone who wants the fork standing on its own.
            parent_session_id: self.parent_session_id.clone(),
            created: now.clone(),
            modified: now,
            archived: false,
            pinned: false,
            hidden: false,
            aside: false,
            continue_at: None,
            continue_off: false,
            tokens: None,
            unknown: Default::default(),
        }
    }
}

/// Marks a fork in the sidebar without costing a second row's worth of reading.
/// Truncated to the same width every other title is, and the suffix survives
/// truncation because a title cut off mid-word is what most needs the mark.
///
/// Strips a suffix already there before adding one, so forking a fork reads
/// `(fork)` once rather than stacking one per generation. Nothing tracks
/// lineage here anyway — see `fork_from`, which is an instruction and never a
/// record of it — so a title counting generations would promise more than the
/// rest of the feature keeps.
fn fork_title(parent: &str) -> String {
    const MAX: usize = 60;
    const SUFFIX: &str = " (fork)";

    let base = parent.strip_suffix(SUFFIX).unwrap_or(parent);

    let title = format!("{base}{SUFFIX}");
    if title.chars().count() <= MAX {
        return title;
    }

    let keep = MAX - SUFFIX.chars().count() - 1;
    let truncated: String = base.chars().take(keep).collect();
    format!("{}…{SUFFIX}", truncated.trim_end())
}

/// A worktree name no tree, no session and no branch has claimed.
///
/// The disk, because worktrees outlive the sessions that made them, so a name
/// already there would silently attach this session to someone else's tree.
///
/// The index, because a fork's tree is not created until its first send, so its
/// name lives only there until then. Resolving against disk alone lets anything
/// else drawing a name — another fork, or an ordinary new worktree session — take
/// one a pending fork is already holding, and that fork's `-w` then fails against
/// the tree the other one made. Permanently, since the name is on its index entry
/// by then and every retry redraws the same one.
///
/// Branches, because a settled session frees its name everywhere but there: the
/// `worktree-<name>` branch stays on `origin` after its PR lands, and the PR tab
/// looks a session up by that branch, so a redrawn name opened onto somebody
/// else's merged PR. A stale local branch is the same one rung down — `-B`
/// reuses it silently.
///
/// Every landed PR retires a name for good, so the pool drains; 32³ of them is
/// what keeps that slow.
pub async fn resolve_unclaimed_worktree_name(
    project_path: &str,
    requested: Option<&str>,
) -> Result<String> {
    let mut claimed: Vec<String> = read_index()
        .await?
        .into_iter()
        .filter(|i| i.project_path == project_path)
        .filter_map(|i| i.worktree_name)
        .collect();
    claimed.extend(crate::git::worktree_branch_names(project_path).await);

    // One spawn, read once. A directory that is not a repository answers
    // nothing, which reads as no branches — right, since there is no branch
    // there to reset.
    let branches = crate::git::local_branches(project_path).await;

    let on_disk = |name: &str| Path::new(&worktree_path(project_path, name)).exists();
    let taken = |name: &str| {
        claimed.iter().any(|c| c == name)
            || branches.contains(&crate::git::worktree_branch(name))
            || on_disk(name)
    };

    // A name the user asked for is answered, never silently swapped — so a
    // collision here is an error rather than a redraw.
    if let Some(name) = requested {
        if claimed.iter().any(|c| c == name) {
            bail!("a session is already using the worktree name '{name}'");
        }
        if branches.contains(&crate::git::worktree_branch(name)) {
            bail!(
                "the branch '{}' already exists, so a worktree named '{name}' \
                 would reset it",
                crate::git::worktree_branch(name)
            );
        }
        if on_disk(name) {
            bail!(
                "a worktree named '{name}' already exists at {}",
                worktree_path(project_path, name)
            );
        }
        return Ok(name.to_string());
    }

    for _ in 0..16 {
        let name = random_three_word_name();
        if !taken(&name) {
            return Ok(name);
        }
    }

    bail!("could not find an unused worktree name after 16 attempts")
}

/// The branch a session's work lands on — the reading `--from <session-id>`
/// resolves through, and the same one `sessionBranch` in `pr.ts` takes.
///
/// One rule, stated twice because it has two readers and neither can call the
/// other: the PR tab needs it in the frontend, and basing a worktree on another
/// session's work needs it here. What it must not become is two *different*
/// rules — a `--from` that starts a reviewer on one branch while the header
/// beside it names another is a disagreement nothing on screen could explain.
///
/// `observed` is git's own reading of HEAD, and it wins wherever the session
/// still has a checkout of its own: the recorded branch is a guess made at
/// creation, and a checkout inside the tree moves HEAD without touching it.
///
/// `worktree_removed` is the one case it loses. A relocated session runs in the
/// project root, a checkout shared with every other session and with the
/// reader's own editor, so HEAD there answers "what is this checkout on" and
/// never "where did this session's work land".
///
/// The default branch loses too, where there is a record to keep: HEAD back on
/// it means the session's branch was merged and tidied away, not that its work
/// moved there. See [`adopts_branch`], which keeps that record current.
///
/// The guess itself is just `branch`, with no `worktree-<name>` rebuild beside
/// it: [`SessionIndexItem::new`] and [`SessionIndexItem::fork`] both write that
/// name into the field at creation, so the record already holds it. `pr.ts`
/// rebuilds it because a frontend session object can predate that write.
pub fn session_branch(
    item: &SessionIndexItem,
    observed: Option<&str>,
    default_branch: Option<&str>,
) -> Option<String> {
    if item.worktree_removed {
        return item.branch.clone();
    }

    observed
        .filter(|b| !b.is_empty())
        .filter(|b| !(item.branch.is_some() && default_branch == Some(*b)))
        .map(str::to_string)
        .or_else(|| item.branch.clone())
}

/// `claude -w <name>` places the tree here and names its branch
/// `worktree-<name>` — both confirmed against the worktree fixtures.
pub fn worktree_path(project_path: &str, name: &str) -> String {
    crate::git::worktrees_dir(Path::new(project_path))
        .join(name)
        .to_string_lossy()
        .into_owned()
}

const ADJECTIVES: [&str; 32] = [
    "amber", "brisk", "calm", "dusky", "eager", "fleet", "gentle", "hazy", "ivory", "jolly",
    "keen", "lucid", "mellow", "noble", "opal", "quiet", "rapid", "sunny", "tidy", "vivid",
    "witty", "young", "zesty", "bold", "crisp", "deft", "fair", "glad", "humble", "kind",
    "lively", "merry",
];

const COLORS: [&str; 32] = [
    "azure", "bronze", "crimson", "denim", "emerald", "fuchsia", "gold", "hazel", "indigo", "jade",
    "khaki", "lilac", "maroon", "navy", "olive", "plum", "rose", "sage", "teal", "umber",
    "violet", "wheat", "coral", "cobalt", "ochre", "pearl", "ruby", "slate", "topaz", "cream",
    "mint", "peach",
];

const NOUNS: [&str; 32] = [
    "atlas", "beacon", "cedar", "delta", "ember", "fjord", "grove", "harbor", "isle", "jetty",
    "kite", "lantern", "meadow", "nimbus", "orchard", "pebble", "quarry", "ridge", "summit",
    "tundra", "valley", "willow", "yarrow", "zephyr", "bay", "canyon", "dune", "falcon",
    "glacier", "heron", "inlet", "lagoon",
];

/// Three-word name from v7 UUID entropy — avoids a `rand` dependency. List
/// lengths stay powers of two so `% len` on a byte draws every word evenly.
///
/// Bytes 13–15 only: `uuid` fills bytes 6–11 with a monotonic counter that is
/// reseeded once per millisecond, so a redraw loop running inside one drew the
/// same adjective and colour every time and varied nothing but the noun.
pub(crate) fn random_three_word_name() -> String {
    let bytes = Uuid::now_v7().into_bytes();
    let pick = |i: usize, list: &[&'static str; 32]| list[(bytes[i] as usize) % list.len()];

    format!(
        "{}-{}-{}",
        pick(13, &ADJECTIVES),
        pick(14, &COLORS),
        pick(15, &NOUNS)
    )
}

/// Char-based so a multi-byte prompt can't panic on a byte-index slice.
fn title_from_prompt(prompt: &str) -> String {
    const MAX: usize = 60;
    let title = prompt.trim().replace('\n', " ");

    if title.chars().count() <= MAX {
        return title;
    }

    let truncated: String = title.chars().take(MAX).collect();
    format!("{}…", truncated.trim_end())
}

/// Adds one entry to the index and rewrites it to disk.
pub async fn append_session_index_item(session: SessionIndexItem) -> Result<()> {
    let _guard = INDEX_LOCK.lock().await;

    let mut sessions = read_index().await?;
    sessions.push(session);

    write_session_index(sessions).await
}

/// Records the settable per-session fields, writing only when one changed —
/// the whole index is serialized on every write, and an unchanged send is the
/// ordinary case. `modified` is left to the `InProgress` the send publishes.
pub async fn touch_session_index_item(
    session_id: &str,
    model: ModelId,
    effort: Option<Effort>,
    permission_mode: ApprovalPolicy,
    fast: bool,
) -> Result<()> {
    edit_item(session_id, |item| {
        // An unset pick means "no explicit model" — the truth for a new session,
        // but touching an existing one it must not *erase* a model already recorded.
        // fx's model list is its active provider's and global, so switching provider
        // drops a session's model out of the list, and the composer repairs an
        // out-of-list pick to the unset sentinel; persisting that here would lose
        // the real model and make a later resume omit `--model` and run the new
        // provider's default. Only a real pick overwrites.
        let model = if model.is_unset() { item.model.clone() } else { model };
        // A message brings a set-aside session back, whoever sent it, and
        // stands in for the `continue` a usage limit scheduled.
        let changed = item.model != model
            || item.effort != effort
            || item.permission_mode != permission_mode
            || item.fast != fast
            || item.aside
            || item.continue_at.is_some();
        item.aside = false;
        item.continue_at = None;
        item.continue_off = false;
        item.model = model;
        item.effort = effort;
        item.permission_mode = permission_mode;
        item.fast = fast;
        ((), changed)
    })
    .await?;
    Ok(())
}

/// Brings a set-aside session back, for a queued prompt reaching the child:
/// its send cleared the flag already, but the reader may have set the session
/// aside again while it waited, and delivery is a message like any other. It
/// also stands in for a `continue` scheduled while it waited.
pub async fn clear_on_delivery(session_id: &str) -> Result<()> {
    edit_item(session_id, |item| {
        let changed = item.aside || item.continue_at.is_some();
        item.aside = false;
        item.continue_at = None;
        item.continue_off = false;
        ((), changed)
    })
    .await?;
    Ok(())
}

/// Schedules a session's auto-continue, on. The entry as written where it
/// changed, so the caller announces only a real change.
pub async fn set_continue_at(session_id: &str, at: &str) -> Result<Option<SessionIndexItem>> {
    let written = edit_item(session_id, |item| {
        let changed = item.continue_at.as_deref() != Some(at) || item.continue_off;
        item.continue_at = Some(at.to_string());
        item.continue_off = false;
        (changed.then(|| item.clone()), changed)
    })
    .await?;
    Ok(written.flatten())
}

/// The reader's Cancel, or turning it back on. Only where a continue is
/// scheduled; the entry as written where it changed.
pub async fn set_continue_off(session_id: &str, off: bool) -> Result<Option<SessionIndexItem>> {
    let written = edit_item(session_id, |item| {
        let changed = item.continue_at.is_some() && item.continue_off != off;
        if changed {
            item.continue_off = off;
        }
        (changed.then(|| item.clone()), changed)
    })
    .await?;
    Ok(written.flatten())
}

/// Claims a due continue for its timer: clears it only where it still names
/// `at`, so a send or a newer schedule landing first wins. Answers the entry
/// as written and whether to send — not where the reader cancelled it or
/// settled the session.
pub async fn take_continue_at(session_id: &str, at: &str) -> Result<Option<(SessionIndexItem, bool)>> {
    let written = edit_item(session_id, |item| {
        let ours = item.continue_at.as_deref() == Some(at);
        let send = ours && !item.continue_off && !item.archived;
        if ours {
            item.continue_at = None;
            item.continue_off = false;
        }
        (ours.then(|| (item.clone(), send)), ours)
    })
    .await?;
    Ok(written.flatten())
}

/// Cuts a session loose from the parent that spawned it, so the sidebar draws
/// it as a top-level row rather than nested.
///
/// One-way on purpose: there is no re-attach. Parentage records who *created*
/// a session, which is a fact about the past — a session detached and then
/// re-parented somewhere else would describe a history that never happened,
/// and nothing in the app needs that.
///
/// `modified` is left alone for [`set_session_flags`]'s reason: it orders the
/// list, and detaching must not jump the row to the top of it.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn detach_session(session_id: &str) -> Result<Option<SessionIndexItem>, Fail> {
    Ok(update_item(session_id, |item| {
        item.parent_session_id = None;
        // No parent means no crew, so a hidden session would be listed nowhere.
        item.hidden = false;
        item.clone()
    })
    .await?)
}

/// The hidden sessions `parent_id` started directly — the ones that follow it
/// through settle, delete and worktree removal, since only its crew draws them.
pub async fn hidden_children(parent_id: &str) -> Result<Vec<SessionIndexItem>> {
    Ok(read_index()
        .await?
        .into_iter()
        .filter(|i| {
            i.hidden && i.parent_session_id.as_deref() == Some(parent_id) && i.session_id != parent_id
        })
        .collect())
}

/// Files every session `old` started under `new`, answering their ids. Only for
/// an Atom's reset, where one owner carries on under a new chat id: unlike a
/// detach, the history stays true, since the same Atom made them.
pub async fn reparent_children(old: &str, new: &str) -> Result<Vec<String>> {
    let _guard = INDEX_LOCK.lock().await;
    let mut sessions = read_index().await?;
    let mut moved = Vec::new();
    for item in sessions.iter_mut() {
        if item.parent_session_id.as_deref() == Some(old) && item.session_id != new {
            item.parent_session_id = Some(new.to_owned());
            moved.push(item.session_id.clone());
        }
    }
    if !moved.is_empty() {
        write_session_index(sessions).await?;
    }
    Ok(moved)
}

/// Detaches every session `parent` started, the way [`detach_session`] does one,
/// answering their ids. For deleting an Atom: deleting a session takes its
/// hidden children with it, worktrees and all, and an Atom's are real work.
pub async fn detach_children(parent: &str) -> Result<Vec<String>> {
    let _guard = INDEX_LOCK.lock().await;
    let mut sessions = read_index().await?;
    let mut detached = Vec::new();
    for item in sessions.iter_mut() {
        if item.parent_session_id.as_deref() == Some(parent) && item.session_id != parent {
            item.parent_session_id = None;
            item.hidden = false;
            detached.push(item.session_id.clone());
        }
    }
    if !detached.is_empty() {
        write_session_index(sessions).await?;
    }
    Ok(detached)
}

/// Moves every hidden descendant of `parent_id` to `archived`, answering their
/// ids. Written without [`set_session_flags`]' reporting: one press settles a
/// parent, however many hidden children follow it.
pub async fn archive_hidden_descendants(parent_id: &str, archived: bool) -> Result<Vec<String>> {
    let ids = hidden_descendants(parent_id).await?;
    for id in &ids {
        update_item(id, |item| item.archived = archived).await?;
    }
    Ok(ids)
}

/// Every hidden session below `parent_id`, at any depth: the set that settles
/// and unsettles with it.
pub async fn hidden_descendants(parent_id: &str) -> Result<Vec<String>> {
    let mut ids: Vec<String> = Vec::new();
    let mut i = 0;
    let mut parent = parent_id.to_string();
    loop {
        ids.extend(hidden_children(&parent).await?.into_iter().map(|c| c.session_id));
        let Some(next) = ids.get(i) else { break };
        parent = next.clone();
        i += 1;
    }
    Ok(ids)
}

/// Sets `archived`, `pinned`, `hidden` and/or `aside` on one entry. `None` leaves that
/// flag alone, so the controls share one command without clobbering each
/// other's field. Returns the entry as written, or `None` if the id is unknown.
///
/// The index write alone. The command in `lib.rs` wraps it, since settling
/// also stops the session and that needs the manager.
pub async fn set_session_flags(
    session_id: &str,
    archived: Option<bool>,
    pinned: Option<bool>,
    hidden: Option<bool>,
    aside: Option<bool>,
) -> Result<Option<SessionIndexItem>> {
    let written = update_item(session_id, |item| {
        // Collected here and reported after the write, so a failed write reports
        // nothing. Only a flag that actually *changed* is an action: the frontend
        // sends the value it wants rather than a toggle, so setting `pinned: true`
        // on an already-pinned session is a no-op and not somebody pinning it.
        let mut actions: Vec<&'static str> = Vec::new();

        if let Some(v) = archived {
            if item.archived != v {
                actions.push(if v { "settle" } else { "unsettle" });
            }
            item.archived = v;
        }
        if let Some(v) = pinned {
            if item.pinned != v {
                actions.push(if v { "pin" } else { "unpin" });
            }
            item.pinned = v;
        }
        if let Some(v) = hidden {
            item.hidden = v;
        }
        if let Some(v) = aside {
            if item.aside != v {
                actions.push(if v { "set_aside" } else { "unset_aside" });
            }
            item.aside = v;
            // The sidebar also reads three untouched days as set aside, so taking
            // one back has to restart that clock or it would stay where it was.
            if !v {
                item.modified = now_rfc3339();
            }
        }

        // `modified` is otherwise left alone: it orders the list, and flipping a
        // flag would jump the session to the top of it.
        (actions, item.clone())
    })
    .await?;
    let Some((actions, updated)) = written else {
        return Ok(None);
    };

    // The reader's own vocabulary, not the field's: the row says Settle where
    // the index says `archived`, and the question being asked of this number is
    // about the button.
    for action in actions {
        crate::analytics::feature_used(action);
    }

    Ok(Some(updated))
}

/// Records an issue against a session, answering with the list as written.
///
/// An issue already linked is *replaced* rather than appended: re-tagging is how
/// a stale title gets refreshed, and the alternative is one issue drawn twice
/// under two spellings of its name.
///
/// Matched on the tracker's own id **or** the human identifier, within a
/// tracker — the same reading [`unlink_session_issue`] takes, and for a sharper
/// reason. The two write different things into `id`: a resolved link carries
/// Linear's UUID, while one written blind (`carbon issue link`, or a tag no key
/// could be found for) carries the identifier itself. Keyed on `id` alone,
/// `DRA-53` linked blind and `DRA-53` resolved a moment later are two rows for
/// one issue. Neither spelling can collide with the other — one is a UUID.
///
/// `modified` is left alone for [`set_session_flags`]'s reason — it orders the
/// sidebar, and tagging must not jump the row to the top of it.
pub async fn link_session_issue(session_id: &str, issue: IssueRef) -> Result<Vec<IssueRef>> {
    update_item(session_id, |item| {
        match item.issues.iter_mut().find(|linked| {
            linked.tracker == issue.tracker
                && (linked.id == issue.id
                    || linked.identifier.eq_ignore_ascii_case(&issue.identifier))
        }) {
            Some(existing) => *existing = issue,
            None => item.issues.push(issue),
        }
        item.issues.clone()
    })
    .await?
    .with_context(|| format!("no such session: {session_id}"))
}

/// Removes one link, matched on the tracker's own id *or* the human
/// identifier.
///
/// Both, because the two callers hold different things: the panel has the whole
/// [`IssueRef`] and passes its id, while a person at the CLI types `DRA-53`.
/// Neither spelling can collide with the other — one is a UUID.
///
/// A key the session never carried is not an error: the caller asked for it to
/// be gone, and it is.
pub async fn unlink_session_issue(session_id: &str, key: &str) -> Result<Vec<IssueRef>> {
    update_item(session_id, |item| {
        item.issues
            .retain(|linked| linked.id != key && !linked.identifier.eq_ignore_ascii_case(key));
        item.issues.clone()
    })
    .await?
    .with_context(|| format!("no such session: {session_id}"))
}

/// Drops one session from the index and deletes its `.jsonl` log. Returns
/// whether the index held it — a `false` still means the log was removed if one
/// was there, so an orphaned log can't outlive the entry that named it.
///
/// Index first: a log with no entry is invisible, an entry with no log reads
/// back as a session with no events. Only one of those is a lie the UI shows.
pub async fn delete_session(session_id: &str) -> Result<bool> {
    let existed = {
        let _guard = INDEX_LOCK.lock().await;

        let mut sessions = read_index().await?;
        let before = sessions.len();
        sessions.retain(|i| i.session_id != session_id);

        if sessions.len() == before {
            false
        } else {
            write_session_index(sessions).await?;
            true
        }
    };

    let path = get_session_path(session_id).await?;
    match fs::remove_file(&path).await {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(e).context("failed to delete session log"),
    }

    if uuid::Uuid::parse_str(session_id).is_ok() {
        crate::issues::drafting::delete_conversation(session_id).await.map_err(anyhow::Error::msg)?;
    }
    Ok(existed)
}

/// Sets one entry's status. Returns the entry as written, or `None` if the id
/// is unknown.
///
/// Starting and finishing bump `modified`: the field means "last activity".
/// Starting is the send's bump too, folded in here so a turn costs one index
/// write fewer. Clearing the unread mark is a read, not activity.
pub async fn set_session_status(
    session_id: &str,
    status: SessionStatus,
) -> Result<Option<SessionIndexItem>> {
    update_item(session_id, |item| {
        item.status = status;
        if status != SessionStatus::Idle {
            item.modified = now_rfc3339();
        }
        item.clone()
    })
    .await
}

/// Whether a session recorded on one branch takes `head`, the branch its turn
/// just ended on, as where its work lands.
///
/// The record was written once, at creation, so a session started on `main`
/// that branched and opened a pull request kept naming `main` — and the sidebar
/// mark, the crew and the home card, which have no HEAD of their own to ask,
/// found no PR on it (CBN-56).
///
/// The default branch never takes the record back: "merge it and switch to
/// main" is how such a session usually ends, which is exactly when its mark has
/// to stay. A worktree session is left alone, `pr.ts` rebuilding its branch from
/// the worktree name, and so is a relocated one, whose checkout is not its own.
pub fn adopts_branch(item: &SessionIndexItem, head: &str, default_branch: Option<&str>) -> bool {
    item.worktree_name.is_none()
        && !item.worktree_removed
        && item.branch.as_deref() != Some(head)
        && default_branch != Some(head)
}

/// Keeps the most recently used canvas first without rewriting the index on each edit.
pub(crate) async fn link_canvas(
    id: &str,
    file: crate::session_canvases::CanvasLink,
) -> Result<Option<SessionIndexItem>> {
    Ok(edit_item(id, |item| {
        let links = item.canvases.get_or_insert_with(Vec::new);
        if links.first() == Some(&file) {
            return (None, false);
        }
        links.retain(|old| old != &file);
        links.insert(0, file);
        (Some(item.clone()), true)
    })
    .await?
    .flatten())
}

/// Keep the same document linked across library moves, archiving and restoration.
pub(crate) async fn relocate_linked_canvases(
    relocate: impl Fn(
        &crate::session_canvases::CanvasLink,
    ) -> Option<crate::session_canvases::CanvasLink>,
) -> Result<Vec<SessionIndexItem>> {
    let _guard = INDEX_LOCK.lock().await;
    let mut sessions = read_index().await?;
    let mut updated = Vec::new();
    for item in &mut sessions {
        let Some(links) = &mut item.canvases else {
            continue;
        };
        let mut changed = false;
        for link in links.iter_mut() {
            if let Some(destination) = relocate(link) {
                *link = destination;
                changed = true;
            }
        }
        if !changed {
            continue;
        }
        let mut seen = std::collections::HashSet::new();
        links.retain(|f| seen.insert(f.clone()));
        updated.push(item.clone());
    }
    if !updated.is_empty() {
        write_session_index(sessions).await?;
    }
    Ok(updated)
}

/// Replayed pages may predate canvas tracking. Their links belong after newer, live activity.
pub(crate) async fn recover_canvas_links(
    item: &SessionIndexItem,
    events: &[AgentEvent],
) -> Result<Option<SessionIndexItem>> {
    let files = crate::session_canvases::historical(&item.cwd, events).await;
    if files.iter().all(|f| {
        item.canvases
            .as_ref()
            .is_some_and(|links| links.iter().any(|link| link.same_path(f)))
    }) {
        return Ok(None);
    }
    Ok(edit_item(&item.session_id, |item| {
        let links = item.canvases.get_or_insert_with(Vec::new);
        let before = links.len();
        for file in files {
            if !links.iter().any(|link| link.same_path(&file)) {
                links.push(file);
            }
        }
        let changed = before != links.len();
        (changed.then(|| item.clone()), changed)
    })
    .await?
    .flatten())
}

/// Records the branch a session's work moved to. See [`adopts_branch`], which
/// the caller has already asked.
pub async fn set_session_branch(
    session_id: &str,
    branch: &str,
) -> Result<Option<SessionIndexItem>> {
    update_item(session_id, |item| {
        item.branch = Some(branch.to_string());
        item.clone()
    })
    .await
}

/// Records a model the harness moved the session to on its own — a refusal's
/// fallback — so a resume and the composer follow it.
pub async fn set_session_model(
    session_id: &str,
    model: ModelId,
) -> Result<Option<SessionIndexItem>> {
    update_item(session_id, |item| {
        item.model = model;
        item.clone()
    })
    .await
}

/// Moves a session out of the worktree it was running in and back to its
/// project root, which is what makes it survive the directory being deleted.
///
/// `cwd` is the load-bearing field: `send_msg` reads it off the index rather
/// than trusting its caller, so a session left pointing at a deleted directory
/// would fail to spawn on the next prompt. The CLI meets us here — it resumes
/// a session whose worktree is gone in the launch directory and clears its own
/// worktree binding — so after this write both sides agree the session lives
/// at the project root.
///
/// `worktree_name` goes and `branch` stays, and the second half is the one
/// worth stating. `branch` holds `worktree-<name>` — the branch the CLI made
/// and the work landed on, written there by `new` — not the base it forked
/// from, so it is exactly what the PR lookup needs and the only record of it
/// left once the tree and the local branch are gone. `sessionBranch` falls
/// back to it when there is no worktree name, which is what keeps the PR tab
/// on a settled session pointing at that session's own PR. Clearing it here
/// took the tab away from every worktree session the moment it was tidied up.
///
/// `worktree_removed` is what makes that fallback reachable. The PR tab prefers
/// git's own reading of HEAD over anything the index remembers, and after this
/// write that reading comes from the project root — a checkout shared with
/// every other session and with the reader's editor, so it answers `main` and
/// the tab hides itself again. The flag says "this session no longer has a
/// checkout of its own", which is the fact that settles which of the two wins.
///
/// Returns the entry as written, or `None` for an id the index doesn't hold.
pub async fn relocate_session_to_project(
    session_id: &str,
) -> Result<Option<SessionIndexItem>> {
    update_item(session_id, |item| {
        let root = project_root_of(&item.project_path).to_string();
        item.project_path = root.clone();
        item.cwd = root;
        item.worktree_name = None;
        item.worktree_removed = true;
        item.clone()
    })
    .await
}

/// Marks the sessions whose worktree was deleted before the index recorded it.
///
/// `worktree_removed` arrived after the removal path already worked, so every
/// tree settled before it reads as a session that still owns its directory —
/// which is the one reading that takes its PR tab away, since git's HEAD in the
/// shared project root then outranks the branch the work landed on. Inferred
/// from the shape the relocation leaves behind and nothing else: no worktree
/// name, `cwd` back at the project root, and a `branch` still holding the
/// `worktree-` prefix that only [`SessionIndexItem::new`] mints. A plain
/// session sitting on a branch named that way is the false positive this can
/// produce, and it costs that session its recorded branch instead of its HEAD
/// rather than anything destructive.
///
/// It also repairs the entries that shape cannot describe: a tree removed by
/// anything but Carbon's own delete leaves `cwd` naming a directory that is gone,
/// and every `git` and `gh` spawned there then fails with ENOENT before the
/// binary is reached. See [`surviving_root`] for where those go.
///
/// Those get `worktree_removed` too, including the mis-filed `carbon new` entries
/// that were never worktree sessions at all — so `session_branch` answers their
/// recorded branch, which is the *caller's*, and their PR tab draws the caller's
/// PR. That is the same false positive the shape rule above can produce,
/// arriving by another door, and it is honest here for the same reason: their
/// work did land on that branch.
///
/// Writes only when it changed something, so this is a read on every launch
/// after the first.
pub async fn backfill_removed_worktrees() -> Result<()> {
    let _guard = INDEX_LOCK.lock().await;

    let mut sessions = read_index().await?;
    // `is_dir` rather than a test for ENOENT specifically, which is the defect
    // being repaired. An unreadable directory — macOS TCC before the folder
    // prompt, a stalled network volume — reads as gone here, and that is only
    // safe because every candidate is an ancestor of the `cwd` or the recorded
    // project, so a whole-subtree failure answers false for all of them and
    // `surviving_root` finds nothing to move to. A candidate readable while the
    // `cwd` is not would relocate a session whose tree is merely unreachable,
    // costing it the flag below rather than anything destructive.
    if mark_relocated(&mut sessions, |dir| Path::new(dir).is_dir()) {
        write_session_index(sessions).await?;
    }

    Ok(())
}

/// Split out from the async read so it can be tested without an `index.json`.
/// Answers whether anything changed, which is what decides the write.
fn mark_relocated(items: &mut [SessionIndexItem], dir_exists: impl Fn(&str) -> bool) -> bool {
    let mut changed = false;
    for item in items.iter_mut() {
        if !dir_exists(&item.cwd) {
            if let Some(root) = surviving_root(item, &dir_exists) {
                item.project_path = root.clone();
                item.cwd = root;
                item.worktree_name = None;
                item.worktree_removed = true;
                changed = true;
                continue;
            }
        }

        let relocated = item.worktree_name.is_none()
            && item.cwd == item.project_path
            && item
                .branch
                .as_deref()
                .is_some_and(|b| b.starts_with("worktree-"));

        if relocated && !item.worktree_removed {
            item.worktree_removed = true;
            changed = true;
        }
    }
    changed
}

/// Keep the lost process's outcome separate from read/unread browsing state.
pub async fn reset_in_progress_sessions() -> Result<()> {
    let _guard = INDEX_LOCK.lock().await;

    let mut sessions = read_index().await?;
    let mut changed = false;
    for item in sessions.iter_mut() {
        if item.status == SessionStatus::InProgress {
            let page = match read_session_page(&item.session_id, None, 1).await {
                Ok(page) => page,
                Err(error) => {
                    eprintln!("[session recovery {}] {error:#}", item.session_id);
                    SessionPage { events: vec![], older_before: None, tail_baseline: None }
                }
            };
            let boundary = page.events.iter().rev().find(|event| event.subagent.is_none() && matches!(event.payload,
                AgentEventPayload::TurnCompleted { .. } | AgentEventPayload::TurnStarted { .. } | AgentEventPayload::UserMessage { .. }
            ));
            if boundary.is_some_and(|event| matches!(event.payload, AgentEventPayload::TurnCompleted { .. })) {
                item.status = SessionStatus::Completed;
                changed = true;
                continue;
            }
            item.status = SessionStatus::Idle;
            if !item.interruption.as_ref().is_some_and(|interruption| interruption.reason == "process_exited" && interruption.resumed_at.is_none()) {
            item.interruption = Some(Interruption {
                id: Uuid::now_v7().to_string(),
                reason: "server_restart".into(),
                message: "The server restarted while this session was working. Changes may already have been made. Inspect the work or resume to reconcile it before continuing.".into(),
                at: now_rfc3339(),
                resumed_at: None,
            });
            }
            changed = true;
        }
    }

    if changed {
        write_session_index(sessions).await?;
    }

    Ok(())
}

/// Retain the reason after an explicit continuation or a new prompt takes over.
pub async fn resolve_interruption(session_id: &str, id: &str) -> Result<Option<SessionIndexItem>> {
    Ok(edit_item(session_id, |item| {
        let changed = item.interruption.as_mut().is_some_and(|interruption| interruption.mark_resumed(id));
        (changed.then(|| item.clone()), changed)
    }).await?.flatten())
}

/// Called under the child-identity guard so an old reader cannot interrupt its replacement.
pub async fn record_process_interruption(session_id: &str, why: &str) -> Result<Option<SessionIndexItem>> {
    update_item(session_id, |item| {
        item.interruption = Some(Interruption {
            id: Uuid::now_v7().to_string(), reason: "process_exited".into(), message: why.into(),
            at: now_rfc3339(), resumed_at: None,
        });
        item.clone()
    }).await
}

/// A session's spend, counted off its log. A log that is not there yet is a
/// session that has spent nothing; one that cannot be read is `None`, so the
/// next count tries again rather than recording a zero.
///
/// A Codex session whose log counts nothing is asked of Codex's own rollout:
/// the log carries a thread's total only from the build that began stashing
/// it. The two agree once they overlap — the first total to reach the log is
/// the thread's whole, and is taken whole.
async fn count_tokens(item: &SessionIndexItem) -> Option<u64> {
    let path = get_session_path(&item.session_id).await.ok()?;
    let counted = match fs::read_to_string(path).await {
        Ok(log) => spent_tokens(&log, &item.created),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => 0,
        Err(_) => return None,
    };
    if counted > 0 || item.harness != Harness::Codex {
        return Some(counted);
    }

    let Some(thread_id) = item.thread_id.clone() else {
        return Some(counted);
    };
    // Finding the rollout walks Codex's own folders, read only once the reader agrees (#10).
    if crate::settings::read().await.read_agent_records != Some(true) {
        return Some(counted);
    }
    let from_rollout = tokio::task::spawn_blocking(move || {
        use crate::harness::codex::rollout;
        rollout::spend(rollout::rollouts().get(&thread_id)?)
    })
    .await
    .ok()
    .flatten();
    Some(from_rollout.unwrap_or(counted))
}

/// Counts a session's tokens again and records them. Returns the entry only
/// where the figure moved, so a turn that spent nothing announces nothing.
///
/// The log is read outside `INDEX_LOCK`: it has one writer, the caller, and
/// holding the index across a multi-megabyte read stalls every other session.
pub async fn recount_session_tokens(session_id: &str) -> Result<Option<SessionIndexItem>> {
    let Some(item) = get_session_index_item(session_id).await? else {
        return Ok(None);
    };
    let Some(tokens) = count_tokens(&item).await else {
        return Ok(None);
    };
    let tokens = Some(tokens);
    let written = edit_item(session_id, |item| {
        let moved = item.tokens != tokens;
        item.tokens = tokens;
        (moved.then(|| item.clone()), moved)
    })
    .await?;
    Ok(written.flatten())
}

/// Counts every session that has no figure yet: the ones that predate the
/// field. Run at startup, before a turn can end and count its own.
///
/// A Codex session at zero is asked again each time. Its log can say nothing
/// about turns from before it carried the thread's total, and a zero recorded
/// before the rollout was read, or while Codex's files were out of reach,
/// would otherwise stand for good.
pub async fn backfill_session_tokens() -> Result<()> {
    let _guard = INDEX_LOCK.lock().await;

    let mut sessions = read_index().await?;
    let mut changed = false;
    for item in sessions.iter_mut() {
        let unasked = item.tokens.is_none()
            || (item.tokens == Some(0) && item.harness == Harness::Codex && item.thread_id.is_some());
        if !unasked {
            continue;
        }
        let counted = count_tokens(item).await;
        if counted.is_some() && counted != item.tokens {
            item.tokens = counted;
            changed = true;
        }
    }

    if changed {
        write_session_index(sessions).await?;
    }

    Ok(())
}

/// Replaces one entry's generated title. Returns the entry as written, or
/// `None` if the id is unknown — a session deleted while its title was being
/// generated — or the reader has renamed it, since their name wins.
///
/// `modified` is left alone, like [`set_session_flags`]: it orders the sidebar,
/// and a title landing seconds after the send would jump the session to the top
/// of it for a reason the user never took.
pub async fn set_session_title(session_id: &str, title: &str) -> Result<Option<SessionIndexItem>> {
    let written = edit_item(session_id, |item| {
        let took = item.take_generated_title(title);
        (took.then(|| item.clone()), took)
    })
    .await?;
    Ok(written.flatten())
}

/// The reader's own name for a session, locked against every generated title
/// after it. `modified` is left alone for [`set_session_title`]'s reason.
pub async fn rename_session(session_id: &str, title: &str) -> Result<Option<SessionIndexItem>> {
    update_item(session_id, |item| {
        item.title = title.to_string();
        item.title_locked = true;
        item.clone()
    })
    .await
}

/// Records the id the harness knows this session by.
///
/// Written once, when `thread/start` answers. A session whose entry has gone —
/// deleted while its child was starting — answers `Ok` rather than erroring:
/// there is nothing to record it on and nothing has gone wrong.
pub async fn set_session_thread_id(session_id: &str, thread_id: &str) -> Result<()> {
    update_item(session_id, |item| item.thread_id = Some(thread_id.to_string())).await?;
    Ok(())
}

/// Keeps deferred selections separate from values the agent has acknowledged.
pub async fn set_pending_agent_config(session_id: &str, config_id: &str, value: &str) -> Result<bool> {
    Ok(update_item(session_id, |item| { item.pending_agent_config.get_or_insert_with(Default::default).insert(config_id.into(), value.into()); }).await?.is_some())
}

/// Consumes deferred settings only after every selection has succeeded.
pub async fn clear_pending_agent_config(session_id: &str, config_id: Option<&str>) -> Result<()> {
    update_item(session_id, |item| {
        if let Some(id) = config_id {
            if let Some(values) = &mut item.pending_agent_config { values.remove(id); }
        } else { item.pending_agent_config = None; }
    }).await?;
    Ok(())
}

/// Replaces published ACP state so withdrawn options do not return on resume.
pub async fn replace_session_agent_config(session_id: &str, values: std::collections::BTreeMap<String, String>, model: ModelId, mode: Option<String>) -> Result<()> {
    update_item(session_id, |item| {
        item.agent_config = values;
        item.model = model;
        item.agent_mode = mode;
    }).await?;
    Ok(())
}

/// Stores acknowledged raw ACP settings without constraining vendor values.
pub async fn set_session_agent_config(session_id: &str, config_id: &str, value: &str) -> Result<bool> {
    Ok(update_item(session_id, |item| { item.agent_config.insert(config_id.to_string(), value.to_string()); }).await?.is_some())
}

/// Records an ACP agent's mode on the session. `false` where there is no entry
/// yet, which is a new session whose index row the first send writes.
pub async fn set_session_agent_mode(session_id: &str, mode: &str) -> Result<bool> {
    Ok(update_item(session_id, |item| item.agent_mode = Some(mode.to_string()))
        .await?
        .is_some())
}

/// A level no shipped build can spell, written as one every build can.
///
/// An older Carbon sharing `~/.carbon` deserializes `effort` as its own closed
/// `Effort`, and serde fails a line on an unknown *variant* where it tolerates
/// an unknown field. The index is one JSON array, so that failed line is the
/// whole file: a single session on `ultra` would read as **no sessions at all**
/// in a release build running beside this one. Proven, not assumed.
///
/// So `ultra` goes down as `max` — a real level, one rung below, which that
/// build can run — with the truth beside it under a name it has never heard of.
/// Its `unknown` flatten carries that field through untouched, so the round
/// trip is lossless as long as nothing rewrites `effort` itself.
///
/// This is the same bargain `Harness::Other` makes, and the same ordering rule:
/// protection has to ship *before* the value it protects, never after. It
/// cannot help builds already out there, which is exactly why the stand-in has
/// to be a level they already know rather than a new spelling of "unknown".
fn encode_effort(item: &SessionIndexItem) -> SessionIndexItem {
    let mut out = item.clone();

    if out.effort == Some(Effort::Ultra) {
        out.effort = Some(Effort::Max);
        out.effort_above = Some(Effort::Ultra.as_arg().to_string());
    } else if !carries_unreadable_level(&out) {
        // Never written beside a level that is not the stand-in, or the pair
        // below cannot tell a real `max` from an encoded `ultra`. Dropped here
        // rather than in `decode_effort` for the level a reader moved *down*
        // to: that entry keeps the stand-in and loses the forward field, which
        // is what the two functions have to agree on.
        out.effort_above = None;
    }

    out
}

/// Whether this entry holds a level written by a build newer than this one.
///
/// Such an entry is passed through whole — stand-in and forward field both —
/// rather than repaired or dropped. This build genuinely cannot say what the
/// level is, so the honest thing is to run the stand-in beside it and leave the
/// record for a build that can. Same shape as `SessionIndexItem.unknown`: what
/// cannot be read is preserved, never erased.
fn carries_unreadable_level(item: &SessionIndexItem) -> bool {
    item.effort == Some(Effort::Max)
        && matches!(&item.effort_above, Some(level) if Effort::from_arg(level).is_none())
}

/// The inverse, and it is **conditional on the stand-in still being there**.
///
/// An older build that rewrites this entry writes whatever level its own
/// composer holds while leaving `effort_above` alone in its `unknown` map — so
/// a pair reading `high` + `ultra` means somebody moved the effort down, and
/// honouring the forward field there would silently put the session back on a
/// level the reader just left.
fn decode_effort(item: &mut SessionIndexItem) {
    // A level this build cannot spell is left exactly as it arrived: `effort`
    // stays the stand-in, which is runnable, and the forward field stays put so
    // the next write hands it back rather than erasing what a newer build knew.
    if carries_unreadable_level(item) {
        return;
    }

    if item.effort == Some(Effort::Max) {
        if let Some(above) = item.effort_above.as_deref().and_then(Effort::from_arg) {
            item.effort = Some(above);
        }
    }

    // Cleared so the in-memory item has exactly one place its effort lives.
    // Everything above this line — the frontend included — reads `effort`.
    item.effort_above = None;
}

/// Caller must hold `INDEX_LOCK`: this rewrites the whole file, so a concurrent
/// writer would drop the other's entry.
async fn write_session_index(sessions: Vec<SessionIndexItem>) -> Result<()> {
    let path = get_sessions_dir().await?.join("index.json");
    let encoded: Vec<SessionIndexItem> = sessions.iter().map(encode_effort).collect();
    let stamp = write_atomic_stamped(&path, serde_json::to_string(&encoded)?).await?;
    // What was just written is what the next read would parse back.
    *INDEX_CACHE.lock().unwrap() = stamp.map(|stamp| (stamp, Arc::new(sessions)));
    Ok(())
}

/// Keep edits to the title, flags and other session metadata made during agent startup.
pub(crate) async fn save_agent(pick: &SessionIndexItem) -> Result<()> {
    update_item(&pick.session_id, |item| {
        item.harness = pick.harness;
        item.model = pick.model.clone();
        item.effort = pick.effort;
        item.permission_mode = pick.permission_mode;
        item.fast = pick.fast;
        item.agent_mode = pick.agent_mode.clone();
        item.agent_config = pick.agent_config.clone();
        item.pending_agent_config = pick.pending_agent_config.clone();
        item.thread_id = pick.thread_id.clone();
        item.handoff_pending = pick.handoff_pending;
    }).await?.context("Conversation no longer exists.")
}

pub(crate) async fn native_session_id(id: &str) -> Result<String> {
    Ok(get_session_index_item(id).await?.and_then(|item| item.thread_id).unwrap_or_else(|| id.into()))
}

/// Edits one entry under `INDEX_LOCK` and writes the index back. `None` for an
/// id the index doesn't hold, in which case nothing is written.
async fn update_item<R>(
    session_id: &str,
    f: impl FnOnce(&mut SessionIndexItem) -> R,
) -> Result<Option<R>> {
    edit_item(session_id, |item| (f(item), true)).await
}

/// [`update_item`] whose edit also answers whether to write at all, for an
/// edit that often changes nothing.
async fn edit_item<R>(
    session_id: &str,
    f: impl FnOnce(&mut SessionIndexItem) -> (R, bool),
) -> Result<Option<R>> {
    let _guard = INDEX_LOCK.lock().await;

    let mut sessions = read_index().await?;
    let Some(item) = sessions.iter_mut().find(|i| i.session_id == session_id) else {
        return Ok(None);
    };

    let (out, changed) = f(item);
    if changed {
        write_session_index(sessions).await?;
    }

    Ok(Some(out))
}

/// Looks up one session's index entry by id.
pub async fn get_session_index_item(session_id: &str) -> Result<Option<SessionIndexItem>> {
    let items = cached_index().await?;

    Ok(items.iter().find(|i| i.session_id == session_id).cloned())
}

/// `None` means the id isn't in the index. An indexed session with no log yet
/// is normal — it was written before its process spawned — and yields empty
/// `events` rather than `None`.
///
/// `turns` asks for the newest that many turns alone, read off the end of the
/// log, with `older_before` saying where the rest begins. Opening a long
/// session is otherwise the whole log parsed twice — here and by the
/// webview's `JSON.parse`, the dearer half at ~400ms for a 21MB log — for a
/// transcript that draws its newest eight turns first anyway.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn get_session_by_id(
    session_id: &str,
    turns: Option<u32>,
) -> Result<Option<SessionSnapshot>, Fail> {
    let Some(index_item) = get_session_index_item(session_id).await? else {
        return Ok(None);
    };

    let page = match turns {
        Some(turns) => read_session_page(session_id, None, turns).await?,
        None => SessionPage {
            events: list_session_events(session_id).await?,
            older_before: None,
            tail_baseline: None,
        },
    };

    let index_item = recover_canvas_links(&index_item, &page.events).await?.unwrap_or(index_item);
    Ok(Some(SessionSnapshot {
        index_item,
        events: page.events,
        older_before: page.older_before,
        tail_baseline: page.tail_baseline,
    }))
}

/// The `turns` turns written before byte `before`, for paging a transcript
/// opened with `get_session_by_id`'s `turns` back to its first prompt.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn get_session_page(
    session_id: &str,
    before: u64,
    turns: u32,
    sink: crate::sink::Sink,
) -> Result<SessionPage, Fail> {
    let page = read_session_page(session_id, Some(before), turns).await?;
    if let Some(item) = get_session_index_item(session_id).await? {
        if let Some(updated) = recover_canvas_links(&item, &page.events).await? {
            sink.emit(crate::orchestration::SESSION_CHANGED, &updated)?;
        }
    }
    Ok(page)
}

/// Events from one stretch of a session's log, and the byte offset the
/// stretch starts at — `None` once it reaches the top. An offset stays valid
/// for the life of the file, since the log is only ever appended to.
#[derive(Debug, Serialize, Deserialize, Clone, TS)]
#[ts(export, export_to = "events.ts")]
#[serde(rename_all = "camelCase")]
pub struct SessionPage {
    pub events: Vec<AgentEvent>,
    pub older_before: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub tail_baseline: Option<TailBaseline>,
}

#[derive(Debug, Serialize, Deserialize, Clone, TS)]
#[ts(export, export_to = "events.ts")]
#[serde(rename_all = "camelCase")]
pub struct TailBaseline {
    pub prompt_id: String,
    pub baseline: Option<String>,
}

pub(crate) const REPLAY_EVENTS: usize = 512;
pub(crate) const REPLAY_BYTES: usize = 2 * 1024 * 1024;
const LOG_WINDOW_CAP: usize = 63 * 1024 * 1024;

/// A reset replaces the held transcript with a paged tail; live state is recovered separately.
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionRecovery {
    pub events: Vec<AgentEvent>,
    pub older_before: Option<u64>,
    pub reset: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tail_baseline: Option<TailBaseline>,
}

/// Reads a bounded tail once instead of rebuilding an arbitrarily long missed stretch.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn get_session_recovery(session_id: &str, after: Vec<String>) -> Result<Option<SessionRecovery>, Fail> {
    if get_session_index_item(session_id).await?.is_none() {
        return Ok(None);
    }
    let page = read_session_page(session_id, None, u32::MAX).await?;
    Ok(Some(recovery(page, &after.into_iter().collect())))
}

/// Only a cursor inside the bounded page can connect the held prefix without a gap.
fn recovery(page: SessionPage, held: &HashSet<String>) -> SessionRecovery {
    if let Some(at) = page.events.iter().rposition(|e| held.contains(&e.id)) {
        if encoded_within(&page.events[at + 1..], REPLAY_BYTES) {
            let events = page.events.into_iter().skip(at + 1).collect();
            return SessionRecovery { events, older_before: None, reset: false, tail_baseline: page.tail_baseline };
        }
    }
    SessionRecovery { events: page.events, older_before: page.older_before, reset: true, tail_baseline: page.tail_baseline }
}

/// Legacy log lines can encode smaller than their current event shape; count without retaining a second buffer.
fn encoded_within(value: &(impl Serialize + ?Sized), limit: usize) -> bool {
    struct Budget(usize);
    impl std::io::Write for Budget {
        fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
            if bytes.len() > self.0 { return Err(std::io::Error::other("encoded budget exceeded")); }
            self.0 -= bytes.len();
            Ok(bytes.len())
        }
        fn flush(&mut self) -> std::io::Result<()> { Ok(()) }
    }
    serde_json::to_writer(Budget(limit), value).is_ok()
}

/// Pages may split a turn at the event/byte budget; one oversized event stays whole.
async fn read_session_page(session_id: &str, end: Option<u64>, turns: u32) -> Result<SessionPage> {
    let path = get_session_path(session_id).await?;
    let mut file = match fs::File::open(&path).await {
        Ok(file) => file,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Ok(SessionPage { events: Vec::new(), older_before: None, tail_baseline: None })
        }
        Err(e) => return Err(e).context("could not open session file"),
    };
    let len = file.metadata().await?.len();

    let mut page = read_page(&mut file, end.map_or(len, |end| end.min(len)), turns).await?;
    if end.is_none() && !page.events.iter().any(|e| e.subagent.is_none() && matches!(e.payload, AgentEventPayload::UserMessage { queued: false, .. })) {
        page.tail_baseline = read_tail_baseline(&mut file, page.older_before.unwrap_or(0)).await?;
    }
    Ok(page)
}

/// Stops at whole event boundaries so every earlier byte remains reachable by paging.
async fn read_page(
    file: &mut (impl tokio::io::AsyncRead + tokio::io::AsyncSeek + Unpin),
    end: u64,
    turns: u32,
) -> Result<SessionPage> {
    use std::io::SeekFrom;
    use tokio::io::{AsyncReadExt, AsyncSeekExt};

    let mut start = end;
    let mut chunk = 16 * 1024usize;
    let mut buf = Vec::new();
    let cut = loop {
        if let Some(cut) = page_cut(&buf, start == 0, turns) { break cut; }
        anyhow::ensure!(buf.len() < LOG_WINDOW_CAP, "Transcript event exceeds the 63 MiB page limit; the raw log is retained on the server.");
        let remaining = if buf.len() < REPLAY_BYTES + 1 { REPLAY_BYTES + 1 - buf.len() } else { LOG_WINDOW_CAP - buf.len() };
        let take = chunk.min(remaining).min(start as usize);
        let from = start - take as u64;
        let mut head = vec![0; take];
        file.seek(SeekFrom::Start(from)).await?;
        file.read_exact(&mut head).await?;
        head.extend_from_slice(&buf);
        buf = head;
        start = from;
        chunk = chunk.saturating_mul(2);
    };
    let events = std::str::from_utf8(&buf[cut..])?.lines()
        .map(serde_json::from_str::<AgentEvent>).collect::<Result<Vec<_>, _>>()?;
    let begins = start + cut as u64;
    Ok(SessionPage { events, older_before: (begins > 0).then_some(begins), tail_baseline: None })
}

/// A partial first line is left for the next chunk; a whole oversized last event gets its own page.
fn page_cut(buf: &[u8], at_top: bool, turns: u32) -> Option<usize> {
    let complete = if at_top { 0 } else { buf.iter().position(|&b| b == b'\n')? + 1 };
    let mut cut = buf.len();
    let mut count = 0;
    let mut turn_count = 0;
    while cut > complete {
        let body_end = if buf[cut - 1] == b'\n' { cut - 1 } else { cut };
        let line_start = buf[complete..body_end].iter().rposition(|&b| b == b'\n').map_or(complete, |at| complete + at + 1);
        if count > 0 && buf.len() - line_start > REPLAY_BYTES { return Some(cut); }
        turn_count += opens_turn(&buf[line_start..body_end]) as u32;
        count += 1;
        cut = line_start;
        if count == REPLAY_EVENTS || turn_count == turns.max(1) { return Some(cut); }
    }
    (at_top || (count > 0 && buf.len() > REPLAY_BYTES)).then_some(cut)
}

/// Finds the prompt before a truncated turn without constructing that turn's missing events.
async fn read_tail_baseline(
    file: &mut (impl tokio::io::AsyncRead + tokio::io::AsyncSeek + Unpin),
    mut end: u64,
) -> Result<Option<TailBaseline>> {
    use std::io::SeekFrom;
    use tokio::io::{AsyncReadExt, AsyncSeekExt};
    let mut partial = Vec::new();
    while end > 0 {
        let chunk = (64 * 1024).max(partial.len());
        let from = end.saturating_sub(chunk as u64);
        let mut head = vec![0; (end - from) as usize];
        file.seek(SeekFrom::Start(from)).await?;
        file.read_exact(&mut head).await?;
        head.extend_from_slice(&partial);
        if let Some((start, finish)) = newest_line(&head, from == 0, opens_turn) {
            #[derive(Deserialize)]
            struct Prompt { id: String, payload: Baseline }
            #[derive(Deserialize)]
            struct Baseline { baseline: Option<String> }
            let prompt: Prompt = serde_json::from_slice(&head[start..finish])?;
            return Ok(Some(TailBaseline { prompt_id: prompt.id, baseline: prompt.payload.baseline }));
        }
        let keep = head.iter().position(|&b| b == b'\n').map_or(head.len(), |at| at + 1);
        partial = head[..keep].to_vec();
        anyhow::ensure!(partial.len() <= LOG_WINDOW_CAP, "Transcript event exceeds the 63 MiB page limit; the raw log is retained on the server.");
        end = from;
    }
    Ok(None)
}

/// Reads backwards from byte `end` in doubling chunks until `cut` names where
/// in what is in hand to start, and parses only from there. `None` where `cut`
/// finds nothing all the way to the top.
#[cfg(test)]
async fn read_back(
    file: &mut (impl tokio::io::AsyncRead + tokio::io::AsyncSeek + Unpin),
    end: u64,
    mut chunk: u64,
    cut: impl Fn(&[u8], bool) -> Option<usize>,
) -> Result<Option<(Vec<AgentEvent>, u64)>> {
    use std::io::SeekFrom;
    use tokio::io::{AsyncReadExt, AsyncSeekExt};

    let mut start = end;
    let mut buf = Vec::new();
    let cut = loop {
        let from = start.saturating_sub(chunk);
        let mut head = vec![0; (start - from) as usize];
        file.seek(SeekFrom::Start(from)).await?;
        file.read_exact(&mut head).await?;
        head.extend_from_slice(&buf);
        buf = head;
        start = from;
        chunk *= 2;
        if let Some(cut) = cut(&buf, start == 0) {
            break cut;
        }
        if start == 0 {
            return Ok(None);
        }
    };

    let events = std::str::from_utf8(&buf[cut..])
        .context("malformed session file")?
        .lines()
        .map(serde_json::from_str::<AgentEvent>)
        .collect::<Result<Vec<_>, _>>()
        .context("malformed session file")?;

    Ok(Some((events, start + cut as u64)))
}

/// The newest whole line in `buf` that `matches`, as its start and its end
/// past the newline, walking from the end. The first line is only known whole
/// where `at_top` says `buf` starts the file.
fn newest_line(buf: &[u8], at_top: bool, mut matches: impl FnMut(&[u8]) -> bool) -> Option<(usize, usize)> {
    let mut end = buf.len();
    while end > 0 {
        let body_end = if buf[end - 1] == b'\n' { end - 1 } else { end };
        let start = match buf[..body_end].iter().rposition(|&b| b == b'\n') {
            Some(newline) => newline + 1,
            None if at_top => 0,
            None => return None,
        };
        if matches(&buf[start..body_end]) {
            return Some((start, end));
        }
        end = start;
    }
    None
}

/// Where in `buf` the `turns`-th newest turn opens, walking lines from the end.
/// `None` until that many are in hand.
#[cfg(test)]
fn turn_cut(buf: &[u8], at_top: bool, turns: u32) -> Option<usize> {
    let mut found = 0;
    newest_line(buf, at_top, |line| {
        found += opens_turn(line) as u32;
        found == turns
    })
    .map(|(start, _)| start)
}

/// Just past the newest line whose event id is in `held`.
#[cfg(test)]
fn after_held(buf: &[u8], at_top: bool, held: &HashSet<String>) -> Option<usize> {
    #[derive(Deserialize)]
    struct Line {
        id: String,
    }
    newest_line(buf, at_top, |line| {
        serde_json::from_slice::<Line>(line).is_ok_and(|line| held.contains(&line.id))
    })
    .map(|(_, end)| end)
}

/// Everything logged after the newest event in `held`, for a client that kept
/// a copy of the transcript and wants only what is new. `None` where no line
/// names one — nothing held was ever logged — and the client reads the tail
/// instead.
///
/// Keyed on event ids rather than a byte offset: a kept copy goes on taking
/// live events long after the read that gave it an offset, so an offset would
/// re-send all of those, where the ids the copy ends on say exactly where it
/// stops. Never `seq`, which a subagent restarts.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn get_session_since(session_id: &str, after: Vec<String>) -> Result<Option<Vec<AgentEvent>>, Fail> {
    Ok(read_since(session_id, after.into_iter().collect()).await?)
}

async fn read_since(session_id: &str, held: HashSet<String>) -> Result<Option<Vec<AgentEvent>>> {
    let recovered = recovery(read_session_page(session_id, None, u32::MAX).await?, &held);
    Ok((!recovered.reset).then_some(recovered.events))
}

/// A main-thread prompt that is not queued — the cut `buildTranscript` makes,
/// since a queued prompt folds into the turn it was typed into.
///
/// The substring test does the work and only a hit is parsed: a quote inside a
/// JSON string is always escaped, so it can only match the log's own structure.
fn opens_turn(line: &[u8]) -> bool {
    #[derive(Deserialize)]
    struct Line {
        subagent: Option<serde::de::IgnoredAny>,
        payload: Payload,
    }
    #[derive(Deserialize)]
    struct Payload {
        #[serde(rename = "type")]
        kind: String,
        #[serde(default)]
        queued: bool,
    }

    let Ok(line) = std::str::from_utf8(line) else {
        return false;
    };
    line.contains(r#""type":"user_message""#)
        && serde_json::from_str::<Line>(line).is_ok_and(|line| {
            line.subagent.is_none() && line.payload.kind == "user_message" && !line.payload.queued
        })
}

/// Replays a session's `.jsonl` log into its full event list. Missing file
/// reads as no events, not an error.
pub async fn list_session_events(session_id: &str) -> Result<Vec<AgentEvent>> {
    let path = get_session_path(session_id).await?;

    let buffer = match fs::read_to_string(&path).await {
        Ok(buf) => buf,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(e).context("could not open session file"),
    };

    let events = buffer
        .lines()
        .map(serde_json::from_str::<AgentEvent>)
        .collect::<Result<Vec<_>, _>>()
        .context("malformed session file")?;

    Ok(events)
}

/// Copies a session's log onto a new id, repointing every archived image at the
/// fork's own attachment directory. Returns what the fork will replay.
///
/// The rewrite is what makes the copy stand alone. `ImageRef.path` names a file
/// under `~/.carbon/attachments/<session-id>/`, so a log copied verbatim would
/// draw its pictures out of the parent's directory — and deleting the parent
/// takes that directory with it, blanking images in a session that outlived it.
///
/// Missing images are the ordinary case (a session that attached none), and the
/// directory copy is best-effort for the same reason the archive write is: a
/// picture that fails to copy costs one image, not the fork.
/// `from_cwd` is where the parent runs, so a copied `@mention` keeps naming the
/// tree it was written in.
pub async fn copy_session_log(from: &str, to: &str, from_cwd: &str) -> Result<Vec<AgentEvent>> {
    let mut events = list_session_events(from).await?;

    // A session indexed before its process spawned has no log at all, and
    // nothing is written here rather than an empty one — the caller reads the
    // empty answer as "there is nothing to copy", and leaving no file behind is
    // what keeps a refused fork from stranding one under an unused id.
    if events.is_empty() {
        return Ok(events);
    }

    let attachments = get_home_app_dir().await?.join("attachments");
    let from_dir = attachments.join(from);
    let to_dir = attachments.join(to);
    copy_dir(&from_dir, &to_dir, true).await?;

    repoint_events(&mut events, to, &from_dir, &to_dir, from_cwd);

    let body: String = events
        .iter()
        .map(|e| serde_json::to_string(e).map(|s| format!("{s}\n")))
        .collect::<Result<Vec<_>, _>>()?
        .concat();

    // Written whole rather than appended to, so a fork onto an id that somehow
    // already has a log replaces it instead of interleaving two conversations.
    fs::write(get_session_path(to).await?, body).await?;

    Ok(events)
}

/// Rewrites a copied log to belong to `to`. Split out from the copy so it can be
/// tested without a `~/.carbon` to write into.
fn repoint_events(
    events: &mut [AgentEvent],
    to: &str,
    from_dir: &Path,
    to_dir: &Path,
    from_cwd: &str,
) {
    for event in events {
        // An `@mention` is relative to the tree it was typed in. A fork into a
        // new worktree is a different tree holding its own copy of the same
        // files, so an unrecorded mention would open the fork's copy rather
        // than the one the message named. `get_or_insert` and not a plain set:
        // on a fork of a fork the first ancestor to record one is the tree the
        // message was actually written in.
        if let AgentEventPayload::UserMessage { cwd, .. } = &mut event.payload {
            cwd.get_or_insert_with(|| from_cwd.to_string());
        }

        // The envelope names the session that produced the event, and the
        // frontend routes live events by it. Left alone, the fork's log would
        // open claiming to be its parent's and then grow new events under its own
        // id — one log describing two sessions. `id` is deliberately not
        // re-minted: these are the same events, and nothing joins across sessions
        // on it.
        event.session_id = to.to_string();

        for image in event.payload.images_mut() {
            let Some(path) = &image.path else { continue };
            let Ok(rest) = Path::new(path).strip_prefix(from_dir) else {
                continue;
            };
            image.path = Some(to_dir.join(rest).to_string_lossy().into_owned());
        }

        // A browser card's last picture lives beside the images, so it moves too.
        if let AgentEventPayload::ToolCallCompleted { result, .. } = &mut event.payload {
            if let Some(crate::events::ToolSurface::Browser { frame: Some(path), .. }) = &mut result.surface {
                if let Ok(rest) = Path::new(path.as_str()).strip_prefix(from_dir) {
                    *path = to_dir.join(rest).to_string_lossy().into_owned();
                }
            }
        }
    }
}

/// Best-effort recursive copy. A missing source is the ordinary case — most
/// sessions attach no images — so it is not an error.
async fn copy_dir(from: &Path, to: &Path, session_root: bool) -> Result<()> {
    let mut entries = match fs::read_dir(from).await {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e).context("failed to read attachments"),
    };

    fs::create_dir_all(to).await?;

    while let Some(entry) = entries.next_entry().await? {
        // The gallery archive belongs to the session that generated it. Transcript attachments still follow the fork.
        if session_root && entry.file_name() == "generated" {
            continue;
        }
        let target = to.join(entry.file_name());
        if entry.file_type().await?.is_dir() {
            Box::pin(copy_dir(&entry.path(), &target, false)).await?;
        } else {
            fs::copy(entry.path(), target).await?;
        }
    }

    Ok(())
}

/// Retires a fork's pending-fork instruction once the CLI has carried it out.
/// Returns whether the entry was found; an unknown id means the session was
/// deleted between the spawn and this write, which is nothing to report.
pub async fn clear_fork_from(session_id: &str) -> Result<bool> {
    Ok(update_item(session_id, |item| item.fork_from = None).await?.is_some())
}

pub(crate) async fn finish_handoff(id: &str) -> Result<()> {
    update_item(id, |item| item.handoff_pending = false).await?;
    Ok(())
}

/// Appends one event as a line to the session's `.jsonl` log.
pub async fn append_session_event(session_id: &str, event: AgentEvent) -> Result<()> {
    let path = get_session_path(session_id).await?;

    let mut file = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .await
        .context("failed to open session file")?;

    let line = format!("{}\n", serde_json::to_string(&event)?);

    file.write_all(line.as_bytes()).await?;

    Ok(())
}

/// One unreadable line, kept for investigation.
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParseFailure {
    pub ts: String,
    pub session_id: String,
    /// Which stage gave up: `parse` (no variant matched the wire), `map` (the
    /// mapper errored), or `unknown_subtype` (parsed only by a catch-all).
    pub stage: String,
    pub detail: String,
    /// The raw line, whole. Truncating it would cost exactly the context these
    /// records exist to provide.
    pub raw: String,
}

static FAILURES_LOCK: Mutex<()> = Mutex::const_new(());

/// Records a line the harness layer could not turn into an event.
///
/// One file for the whole app, not one per session: these describe how well
/// this build covers the wire format, which is a property of the build rather
/// than of any conversation — and hunting a coverage gap across N session logs
/// is the thing that makes it never get done. Deliberately kept out of the
/// session `.jsonl`, whose contract is the normalized event model.
///
/// Unlike a session log this file has many concurrent writers, so it takes a
/// lock: a raw line can exceed the size the OS appends atomically, and two
/// sessions failing at once would interleave into unparseable records.
pub async fn record_parse_failure(
    session_id: &str,
    stage: &str,
    detail: &str,
    raw: &str,
) -> Result<()> {
    let failure = ParseFailure {
        ts: now_rfc3339(),
        session_id: session_id.to_string(),
        stage: stage.to_string(),
        detail: detail.to_string(),
        raw: raw.to_string(),
    };

    let path = get_home_app_dir().await?.join("parse_failures.jsonl");
    let line = format!("{}\n", serde_json::to_string(&failure)?);

    let _guard = FAILURES_LOCK.lock().await;

    let mut file = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .await
        .context("failed to open parse failure log")?;

    file.write_all(line.as_bytes()).await?;

    Ok(())
}

/// Reads the log's highest `seq` to continue its counter on resume.
pub async fn next_seq_by_session_id(session_id: &str) -> Result<u64> {
    let path = get_session_path(session_id).await?;

    let buf = match fs::read_to_string(&path).await {
        Ok(buf) => buf,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(0),
        Err(e) => return Err(e).context("could not read session file"),
    };

    Ok(max_seq(&buf).map_or(0, |seq| seq + 1))
}

/// The highest `seq`, never the last line's: a Claude Code subagent's events
/// carry their *own* sequence restarting at 0 and are persisted into this same
/// log, so a log settling on one restarted the whole session at 0 and every
/// later event sorted above the entire history.
///
/// Every line counts, subagent or not. Codex numbers all of its through the
/// main counter, so filtering those out would hand a live `seq` out twice —
/// where over-counting only ever leaves a gap, and nothing reads `seq` but
/// comparison. The max also heals a log already written the broken way. A line
/// that will not parse is skipped, since refusing to resume over one is worse
/// than the gap.
fn max_seq(buf: &str) -> Option<u64> {
    #[derive(Deserialize)]
    struct SeqLine {
        seq: u64,
    }

    buf.lines()
        .filter_map(|line| serde_json::from_str::<SeqLine>(line).ok())
        .map(|line| line.seq)
        .max()
}

/// Path to a session's `.jsonl` log under the sessions dir.
pub async fn get_session_path(session_id: &str) -> Result<PathBuf> {
    let path = get_sessions_dir()
        .await?
        .join(format!("{session_id}.jsonl"));

    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_old_send_cannot_retire_a_new_process_interruption() {
        let mut interruption = Interruption {
            id: "new-process-exit".into(), reason: "process_exited".into(), message: "Child died".into(),
            at: now_rfc3339(), resumed_at: None,
        };
        assert!(!interruption.mark_resumed("earlier-restart"));
        assert!(interruption.resumed_at.is_none());
        assert!(interruption.mark_resumed("new-process-exit"));
        let resumed_at = interruption.resumed_at.clone();
        assert!(!interruption.mark_resumed("new-process-exit"));
        assert_eq!(interruption.resumed_at, resumed_at);
        assert_eq!(interruption.reason, "process_exited");
    }

    #[test]
    fn windows_worktree_spellings_keep_the_original_root() {
        assert_eq!(worktree_name(r"C:\Users\Zoë\.claude\worktrees\opal-plum\apps"), Some("opal-plum"));
        assert_eq!(worktree_root_of(r"C:\Repos\carbon/.claude\worktrees/opal-plum"), Some(r"C:\Repos\carbon"));
        assert_eq!(worktree_root_of(r"\\server\share\repo\.claude\worktrees\opal-plum\"), Some(r"\\server\share\repo"));
        assert_eq!(worktree_root_of(r"C:\repo\.claude\worktrees\opal\src"), None);
        assert_eq!(worktree_root_of(r"C:\repo\.claude\worktrees\"), None);
    }

    #[test]
    fn private_file_replacement_stays_private_and_never_follows_the_destination() {
        let dir = std::env::temp_dir().join(format!("carbon-private-{}", Uuid::now_v7()));
        std::fs::create_dir(&dir).unwrap();
        let path = dir.join("credential");
        write_private_atomic(&path, b"first").unwrap();
        write_private_atomic(&path, b"second").unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"second");
        assert!(create_private_file(&path).is_err());
        #[cfg(unix)]
        {
            use std::os::unix::fs::{symlink, PermissionsExt};
            assert_eq!(path.metadata().unwrap().permissions().mode() & 0o777, 0o600);
            let outside = dir.join("outside");
            std::fs::write(&outside, b"keep").unwrap();
            std::fs::remove_file(&path).unwrap();
            symlink(&outside, &path).unwrap();
            assert!(open_regular_nofollow(&path).is_err());
            write_private_atomic(&path, b"replacement").unwrap();
            assert_eq!(std::fs::read(outside).unwrap(), b"keep");
        }
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn file_lock_excludes_a_second_process_and_releases_on_drop() {
        const KEY: &str = "CARBON_STORAGE_LOCK_PROBE";
        if let Some(path) = std::env::var_os(KEY) {
            let file = std::fs::OpenOptions::new().read(true).write(true).open(path).unwrap();
            assert!(file.try_lock().is_err());
            return;
        }
        let dir = std::env::temp_dir().join(format!("carbon-lock-{}", Uuid::now_v7()));
        std::fs::create_dir(&dir).unwrap();
        let path = dir.join("lock");
        let first = lock_file(&path).unwrap();
        let status = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "store::tests::file_lock_excludes_a_second_process_and_releases_on_drop"])
            .env(KEY, &path).status().unwrap();
        assert!(status.success());
        drop(first);
        drop(lock_file(&path).unwrap());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn junction_checks_never_follow_or_remove_the_target() {
        let dir = std::env::temp_dir().join(format!("carbon-junction-{}", Uuid::now_v7()));
        let target = dir.join("target");
        let link = dir.join("link");
        std::fs::create_dir_all(&target).unwrap();
        std::fs::write(target.join("keep"), b"keep").unwrap();
        windows_files::junction(&link, &target).unwrap();
        assert!(is_link(&link.symlink_metadata().unwrap()));
        assert!(windows_files::pin_directory(&link).is_err());
        assert_eq!(windows_files::identity(&link).unwrap(), windows_files::identity(&target).unwrap());
        std::fs::remove_dir(&link).unwrap();
        assert_eq!(std::fs::read(target.join("keep")).unwrap(), b"keep");
        let pinned = windows_files::pin_directory(&target).unwrap();
        assert!(std::fs::rename(&target, dir.join("moved")).is_err());
        drop(pinned);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_worktree_build_names_its_own_dev_home() {
        assert_eq!(worktree_name("/r/.claude/worktrees/opal-plum/apps/desktop/src-tauri"), Some("opal-plum"));
        assert_eq!(worktree_name("/r/.claude/worktrees/a/.claude/worktrees/b/apps"), Some("b"));
        assert_eq!(worktree_name("/r/apps/desktop/src-tauri"), None);
        assert_eq!(worktree_name("/r/.claude/worktrees/"), None);
    }

    /// Another build replacing the index must be read back, or the next
    /// whole-file rewrite here erases what it wrote.
    #[tokio::test]
    async fn the_index_cache_sees_a_file_replaced_under_it() {
        let dir = std::env::temp_dir().join(format!("carbon-index-{}", Uuid::now_v7()));
        fs::create_dir_all(&dir).await.unwrap();
        let path = dir.join("index.json");
        let item = |id: &str| {
            SessionIndexItem::new(
                id,
                Harness::ClaudeCode,
                "/p",
                "/p",
                None,
                None,
                "hi",
                ModelId::new("opus"),
                None,
                ApprovalPolicy::Auto,
                false,
                None,
            )
        };

        write_atomic(&path, serde_json::to_string(&[item("a")]).unwrap()).await.unwrap();
        let first = cached_index_at(&path).await.unwrap();
        assert!(Arc::ptr_eq(&first, &cached_index_at(&path).await.unwrap()), "unchanged file re-parsed");

        write_atomic(&path, serde_json::to_string(&[item("a"), item("b")]).unwrap()).await.unwrap();
        let ids: Vec<String> =
            cached_index_at(&path).await.unwrap().iter().map(|i| i.session_id.clone()).collect();
        assert_eq!(ids, ["a", "b"]);

        fs::remove_dir_all(&dir).await.unwrap();
    }

    /// A redraw loop runs inside one millisecond, where v7's counter bytes hold
    /// still — so the name must be drawn from the random tail, or every retry
    /// keeps the same adjective and colour. 16 draws over 1024 prefixes all
    /// agreeing by chance is 1024⁻¹⁵.
    #[test]
    fn fast_redraws_vary_every_word() {
        let prefixes: std::collections::HashSet<String> = (0..16)
            .map(|_| random_three_word_name())
            .map(|n| n.rsplit_once('-').unwrap().0.to_string())
            .collect();
        assert!(prefixes.len() > 1, "only drew {prefixes:?}");
    }
    use crate::events::{AgentEventPayload, ImageRef, ToolResult};

    /// A field a *newer* build wrote has to survive being read and written back
    /// by this one.
    ///
    /// This is the failure it exists for, and it is not hypothetical: a
    /// released 0.8.2 sharing `~/.carbon` with a dev build rewrote the whole
    /// index through its own struct and erased `threadId` from every Codex
    /// session, which turned live work into "this session has no Codex thread
    /// to resume". Without the catch-all, the assert below is what breaks.
    #[test]
    fn a_field_from_a_newer_build_survives_a_round_trip() {
        let newer = r#"{"sessionId":"a","harness":"claude_code","cwd":"/p","projectPath":"/p",
            "branch":null,"worktreeName":null,"title":"t","created":"c","modified":"m",
            "archived":false,"pinned":false,"somethingWeHaveNotShippedYet":{"keep":[1,2]}}"#;

        let item: SessionIndexItem = serde_json::from_str(newer).unwrap();
        let written: Value = serde_json::from_str(&serde_json::to_string(&item).unwrap()).unwrap();

        assert_eq!(
            written.get("somethingWeHaveNotShippedYet"),
            Some(&serde_json::json!({"keep": [1, 2]})),
            "an unknown field was dropped on write, which is how a shared index downgrades"
        );
        // The known fields still land where they belong rather than being
        // swallowed by the catch-all beside them.
        assert_eq!(item.session_id, "a");
        assert!(item.unknown.get("sessionId").is_none());
    }

    /// Every field of a fully populated entry, out and back, byte for byte.
    ///
    /// The index is rewritten *whole*, so a field this build reads into the
    /// wrong place, or writes under a different key, is not a parse error — it
    /// is silent data loss on the next write, and the reader finds out when
    /// resume answers "no thread to resume" for work that is still alive.
    ///
    /// Deliberately a JSON literal rather than a constructed struct: a
    /// constructed one round-trips through the same field list twice and so
    /// agrees with itself whatever it is called on disk. This names the wire.
    #[test]
    fn a_whole_index_entry_round_trips_with_nothing_lost() {
        let on_disk = serde_json::json!({
            "sessionId": "0198c0de-dead-7000-8000-00000000beef",
            "harness": "codex",
            "cwd": "/work/proj/.claude/worktrees/calm-owl",
            "projectPath": "/work/proj",
            "branch": "worktree-calm-owl",
            "worktreeName": "calm-owl",
            "worktreeRemoved": true,
            "title": "Add the issue panel (fork)",
            "titleLocked": true,
            "model": "gpt56_sol",
            "effort": "xhigh",
            "permissionMode": "plan",
            "fast": true,
            "status": "completed",
            "forkFrom": "0198c0de-dead-7000-8000-00000000cafe",
            "threadId": "thread_01JABCDEF",
            "issues": [{
                "tracker": "linear",
                "id": "b8f1e0aa-0000-4000-8000-000000000001",
                "identifier": "DRA-53",
                "title": "Add the issue panel",
                "url": "https://linear.app/carbonhq/issue/DRA-53",
            }],
            "parentSessionId": "0198c0de-dead-7000-8000-00000000f00d",
            "created": "2026-08-30T09:00:00Z",
            "modified": "2026-08-30T09:41:00Z",
            "archived": false,
            "pinned": true,
            "hidden": true,
            "aside": true,
            "continueAt": "2026-08-30T14:01:00Z",
            "continueOff": true,
            "somethingWeHaveNotShippedYet": {"keep": [1, 2]},
        });

        let item: SessionIndexItem = serde_json::from_value(on_disk.clone()).unwrap();
        let written: Value = serde_json::to_value(&item).unwrap();

        assert_eq!(
            written, on_disk,
            "a field changed shape between reading the index and writing it back"
        );

        // And it landed in the fields rather than all of it in the catch-all,
        // which would satisfy the comparison above and lose every rule that
        // reads one of these.
        assert_eq!(item.model.as_str(), "gpt56_sol");
        assert_eq!(item.thread_id.as_deref(), Some("thread_01JABCDEF"));
        assert_eq!(item.issues.len(), 1);
        assert!(item.worktree_removed);
        assert_eq!(item.unknown.len(), 1);
    }

    /// The model id is the field this slice changed, so every spelling on disk
    /// has to survive the trip that rewrites the index around it.
    ///
    /// These are the ten the closed enum could write, plus the two sentinels.
    /// A pi model id joins them the day pi ships, and it is the reason the
    /// closed enum had to go: no arm here could have named it.
    #[test]
    fn every_model_id_on_disk_survives_a_rewrite() {
        for spelling in [
            "opus",
            "sonnet",
            "fable",
            "haiku",
            "gpt56_sol",
            "gpt56_terra",
            "gpt56_luna",
            "gpt55",
            "gpt54",
            "gpt54_mini",
            "anthropic/claude-sonnet-4-5",
            "opus-4-1-20250805",
        ] {
            let on_disk = serde_json::json!({
                "sessionId": "a", "harness": "claude_code", "cwd": "/p", "projectPath": "/p",
                "branch": null, "worktreeName": null, "title": "t", "model": spelling,
                "created": "c", "modified": "m", "archived": false, "pinned": false,
            });

            let item: SessionIndexItem = serde_json::from_value(on_disk.clone()).unwrap();
            let written: Value = serde_json::to_value(&item).unwrap();

            assert_eq!(
                written.get("model"),
                on_disk.get("model"),
                "{spelling} did not survive being written back"
            );
        }

        // Both spellings of "this build cannot name it" write as one, so the
        // sentinel cannot drift into two values that compare unequal.
        for sentinel in ["unknown", ""] {
            let on_disk = serde_json::json!({
                "sessionId": "a", "harness": "claude_code", "cwd": "/p", "projectPath": "/p",
                "branch": null, "worktreeName": null, "title": "t", "model": sentinel,
                "created": "c", "modified": "m", "archived": false, "pinned": false,
            });

            let item: SessionIndexItem = serde_json::from_value(on_disk).unwrap();

            assert!(item.model.is_unset());
            assert_eq!(serde_json::to_value(&item.model).unwrap(), Value::from(""));
        }
    }

    /// A closed `Effort` with no `Ultra`, which is every shipped build's. The
    /// point of the pair below is what *this* type can read.
    #[derive(Debug, serde::Deserialize)]
    #[serde(rename_all = "snake_case")]
    enum OlderBuildEffort {
        Low,
        Medium,
        High,
        Xhigh,
        Max,
    }

    #[derive(Debug, serde::Deserialize)]
    struct OlderBuildItem {
        #[serde(default)]
        effort: Option<OlderBuildEffort>,
        #[serde(flatten)]
        unknown: std::collections::HashMap<String, Value>,
    }

    fn item_on(effort: Option<Effort>) -> SessionIndexItem {
        let mut item: SessionIndexItem = serde_json::from_value(serde_json::json!({
            "sessionId": "a", "harness": "claude_code", "cwd": "/p", "projectPath": "/p",
            "branch": null, "worktreeName": null, "title": "t", "model": "gpt56_sol",
            "created": "c", "modified": "m", "archived": false, "pinned": false,
        }))
        .unwrap();
        item.effort = effort;
        item
    }

    #[test]
    fn only_a_handoff_into_a_new_worktree_runs_setup() {
        let mut item = item_on(None);
        item.handoff_pending = true;
        assert!(item.needs_checkout_setup());
        assert!(!item.needs_worktree_setup());
        item.worktree_name = Some("move-test".into());
        assert!(item.needs_worktree_setup());
        item.thread_id = Some("started".into());
        assert!(!item.needs_worktree_setup());
    }

    #[test]
    fn agent_handoff_keeps_the_carbon_id_and_isolates_native_sessions() {
        let mut item = item_on(Some(Effort::High));
        let id = item.session_id.clone();
        item.agent_mode = Some("previous".into());
        item.agent_config.insert("model".into(), "previous".into());
        item.pending_agent_config = Some(item.agent_config.clone());
        item.handoff_pending = true;
        assert!(item.needs_checkout_setup());
        item.thread_id = Some("old-thread".into());
        item.change_agent(Harness::Codex, ModelId::new("gpt56_sol"), None, ApprovalPolicy::Auto, false);
        assert!(item.thread_id.is_none());
        assert!(item.agent_mode.is_none() && item.agent_config.is_empty() && item.pending_agent_config.is_none());
        assert!(item.handoff_pending);
        let mut ids = HashSet::new();
        for agent in [Harness::ClaudeCode, Harness::Pi, Harness::Grok, Harness::ClaudeCode] {
            item.change_agent(agent, ModelId::default(), None, ApprovalPolicy::Auto, false);
            assert_eq!(item.session_id, id);
            assert_ne!(item.native_id(), id);
            assert!(!item.needs_checkout_setup());
            assert!(ids.insert(item.native_id().to_owned()));
        }
    }

    /// The whole reason `ultra` is not written as itself. Serde tolerates an
    /// unknown *field* and fails a line on an unknown *variant*, and the index
    /// is one array — so one session on `ultra` would read as **no sessions**
    /// in a release build sharing `~/.carbon` with this one.
    #[test]
    fn an_older_build_reads_every_session_beside_an_ultra_one() {
        let written =
            serde_json::to_string(&[encode_effort(&item_on(Some(Effort::Ultra)))]).unwrap();

        let read: Vec<OlderBuildItem> =
            serde_json::from_str(&written).expect("an older build must still read the index");

        assert_eq!(read.len(), 1);
        // A real level it can run, one rung below what was asked for.
        assert!(matches!(read[0].effort, Some(OlderBuildEffort::Max)));
        // And the truth rides along in the map that carries it back untouched.
        assert_eq!(read[0].unknown.get("effortAbove"), Some(&Value::from("ultra")));

        // Nothing anywhere in the file spells the variant it cannot parse.
        assert!(!written.contains("\"effort\":\"ultra\""));
    }

    /// The same protection turned on itself. `effort_above` is a `String`
    /// precisely so a rung invented after this build can sit in it: typed as
    /// `Effort` it would fail this build's line and take the whole index with
    /// it, which is the failure the pair exists to prevent.
    ///
    /// So a future level is *carried*, not repaired and not dropped — this
    /// build runs the stand-in beside it and hands the record back intact, the
    /// way `unknown` treats a field it has never heard of.
    #[test]
    fn a_level_from_a_newer_build_is_carried_rather_than_read_or_lost() {
        let from_the_future = serde_json::json!({
            "sessionId": "a", "harness": "claude_code", "cwd": "/p", "projectPath": "/p",
            "branch": null, "worktreeName": null, "title": "t", "model": "gpt56_sol",
            "created": "c", "modified": "m", "archived": false, "pinned": false,
            "effort": "max", "effortAbove": "hyper",
        });

        let mut item: SessionIndexItem = serde_json::from_value(from_the_future)
            .expect("a rung this build cannot spell must not fail the line");
        decode_effort(&mut item);

        // Runnable, and honestly one this build understands.
        assert_eq!(item.effort, Some(Effort::Max));
        // Still here, so the next write gives it back.
        assert_eq!(item.effort_above.as_deref(), Some("hyper"));

        let rewritten = serde_json::to_value(encode_effort(&item)).unwrap();
        assert_eq!(rewritten["effort"], Value::from("max"));
        assert_eq!(rewritten["effortAbove"], Value::from("hyper"));
    }

    /// Carrying it must not outlive the stand-in it hangs off. Moving the
    /// effort down is the reader saying they want that level, and an unreadable
    /// forward field is no more entitled to survive that than a readable one.
    #[test]
    fn a_carried_level_is_dropped_once_the_stand_in_moves() {
        let mut item = item_on(Some(Effort::Max));
        item.effort_above = Some("hyper".to_string());
        item.effort = Some(Effort::Low);

        let rewritten = serde_json::to_value(encode_effort(&item)).unwrap();

        assert_eq!(rewritten["effort"], Value::from("low"));
        assert_eq!(rewritten.get("effortAbove"), None);
    }

    #[test]
    fn ultra_survives_the_round_trip_and_every_other_level_is_untouched() {
        for level in [
            None,
            Some(Effort::Low),
            Some(Effort::Xhigh),
            Some(Effort::Max),
            Some(Effort::Ultra),
        ] {
            let written = serde_json::to_string(&[encode_effort(&item_on(level))]).unwrap();
            let mut read: Vec<SessionIndexItem> = serde_json::from_str(&written).unwrap();
            read.iter_mut().for_each(decode_effort);

            assert_eq!(read[0].effort, level, "{level:?} did not survive");
            // One place the level lives in memory, so nothing downstream has to
            // know the encoding exists.
            assert_eq!(read[0].effort_above, None);
        }

        // A level that is not the stand-in must never carry the forward field,
        // or a real `max` becomes indistinguishable from an encoded `ultra`.
        let plain = serde_json::to_string(&encode_effort(&item_on(Some(Effort::Max)))).unwrap();
        assert!(!plain.contains("effortAbove"));
    }

    /// An older build rewrites the whole file through its own struct, so it
    /// writes its composer's level into `effort` while `effortAbove` rides
    /// along in `unknown` untouched. Honouring the forward field there would
    /// put the session back on the level the reader just moved off.
    #[test]
    fn a_stale_forward_field_loses_to_the_level_beside_it() {
        let mut moved_down: SessionIndexItem = serde_json::from_value(serde_json::json!({
            "sessionId": "a", "harness": "claude_code", "cwd": "/p", "projectPath": "/p",
            "branch": null, "worktreeName": null, "title": "t", "model": "gpt56_sol",
            "created": "c", "modified": "m", "archived": false, "pinned": false,
            "effort": "high", "effortAbove": "ultra",
        }))
        .unwrap();

        decode_effort(&mut moved_down);

        assert_eq!(moved_down.effort, Some(Effort::High));
        assert_eq!(moved_down.effort_above, None);
    }

    #[test]
    fn index_entries_written_before_these_fields_still_read() {
        let legacy = r#"{"sessionId":"a","harness":"claude_code","cwd":"/p","projectPath":"/p",
            "branch":null,"worktreeName":null,"title":"t","created":"c","modified":"m",
            "archived":false,"pinned":false}"#;

        let item: SessionIndexItem = serde_json::from_str(legacy).unwrap();

        assert_eq!(item.status, SessionStatus::Idle);
        // Reads back as a model no build lists, so it can never reach a spawn.
        assert!(item.model.is_unset());
        assert!(crate::models::find_model(&item.model).is_none());
        // Absent reads as the composer's own default, so an old session resumes
        // under the mode its picker would show.
        assert_eq!(item.permission_mode, ApprovalPolicy::Auto);
    }

    #[test]
    fn legacy_index_entry_reads_as_no_pending_fork() {
        let legacy = r#"{"sessionId":"a","harness":"claude_code","cwd":"/p","projectPath":"/p",
            "branch":null,"worktreeName":null,"title":"t","created":"c","modified":"m",
            "archived":false,"pinned":false}"#;

        let item: SessionIndexItem = serde_json::from_str(legacy).unwrap();

        // The field is an instruction, so absent has to read as "nothing to do".
        // Reading it any other way would fork every session predating it on its
        // next send.
        assert_eq!(item.fork_from, None);
    }

    #[test]
    fn a_windows_entry_saved_with_the_verbatim_prefix_reads_back_plain() {
        let saved = r#"{"sessionId":"a","harness":"claude_code",
            "cwd":"\\\\?\\C:\\ade\\.claude\\worktrees\\w","projectPath":"\\\\?\\C:\\ade",
            "branch":null,"worktreeName":"w","title":"t","created":"c","modified":"m",
            "archived":false,"pinned":false}"#;

        let item: SessionIndexItem = serde_json::from_str(saved).unwrap();

        assert_eq!(item.cwd, r"C:\ade\.claude\worktrees\w");
        assert_eq!(item.project_path, r"C:\ade");
    }

    /// The whole file, not the one entry. `index.json` is parsed as a single
    /// `Vec`, so a value serde refuses fails the line and the line is the file
    /// — which is how one `"harness":"pi"` from a dev build made a released app
    /// read 256 real sessions as none at all.
    ///
    /// The unknown entry survives too, spelling intact. Dropping it would be
    /// worse than the crash rather than milder: the index is rewritten whole,
    /// so an entry left out of a read is deleted by the next write.
    #[test]
    fn one_unknown_harness_does_not_cost_the_other_entries() {
        let entry = |id: &str, harness: &str| {
            format!(
                r#"{{"sessionId":"{id}","harness":"{harness}","cwd":"/p","projectPath":"/p",
                "branch":null,"worktreeName":null,"title":"t","created":"c","modified":"m",
                "archived":false,"pinned":false}}"#
            )
        };
        let file = format!(
            "[{},{},{}]",
            entry("a", "claude_code"),
            entry("b", "some_future_agent"),
            entry("c", "codex")
        );

        let items: Vec<SessionIndexItem> = serde_json::from_str(&file).expect("reads");

        assert_eq!(items.len(), 3);
        assert_eq!(items[0].harness, Harness::ClaudeCode);
        assert_eq!(items[1].harness, Harness::Other("some_future_agent"));
        assert_eq!(items[2].harness, Harness::Codex);

        // And written back as it arrived, so an old build rewriting the index
        // leaves a newer build's sessions exactly as it found them.
        let rewritten = serde_json::to_string(&items).expect("writes");
        assert!(rewritten.contains(r#""harness":"some_future_agent""#));
    }

    /// Every fork records where it came from, whatever its harness forks *by*.
    ///
    /// The field carries two facts and only one of them is Claude Code's. It is
    /// an instruction to run `--resume <parent> --fork-session`, which
    /// `send_msg` filters on `fork_needs_cli` so pi never sees it that way —
    /// pi's fork is whole the moment its session file is copied. It is also the
    /// only record that a fork has not spawned yet, and *that* is what tells
    /// `send_msg` a worktree fork's directory still has to be made.
    ///
    /// Leaving it unset for pi was the first shape, and it cost exactly that:
    /// a pi fork into a new worktree was spawned straight into a directory
    /// nobody had made. Probing the directory instead is the other wrong fix —
    /// a tree deleted by hand reads the same way, and remaking it runs
    /// `worktree add -B`, which resets the branch and takes its commits along.
    #[test]
    fn a_fork_records_its_parent_whichever_harness_it_is_on() {
        for harness in [Harness::ClaudeCode, Harness::Pi, Harness::Grok, Harness::Fx] {
            let parent = SessionIndexItem::new(
                "parent",
                harness,
                "/p",
                "/p",
                None,
                None,
                "add the PR panel",
                ModelId::new("opus"),
                Some(Effort::High),
                ApprovalPolicy::Auto,
                false,
                None,
            );

            assert_eq!(
                parent.fork("child", None).fork_from.as_deref(),
                Some("parent"),
                "{harness:?} loses the one record that this fork has not spawned"
            );
        }

        assert!(
            Harness::ClaudeCode.caps().fork_needs_cli,
            "its conversation is forked lazily, on the first send"
        );
        assert!(
            !Harness::Pi.caps().fork_needs_cli,
            "copying the session file is the whole of pi's fork"
        );
        assert!(
            Harness::Grok.caps().fork_needs_cli,
            "its copy is a request, made on the child the first send spawns"
        );
        assert!(
            !Harness::Fx.caps().fork_needs_cli,
            "`fx session recover` made the copy at the press"
        );
    }

    /// A rename outlives every generated title landing after it, the fork
    /// included — grok titles mid-turn and `title.rs` lands seconds late.
    #[test]
    fn a_renamed_session_keeps_its_name() {
        let mut item = SessionIndexItem::new(
            "s",
            Harness::Grok,
            "/p",
            "/p",
            None,
            None,
            "fix the login bug",
            ModelId::new("grok"),
            None,
            ApprovalPolicy::Auto,
            false,
            None,
        );
        assert!(item.take_generated_title("Fix Login Bug"));
        assert_eq!(item.title, "Fix Login Bug");

        item.title = "Mine".into();
        item.title_locked = true;
        assert!(!item.take_generated_title("Something Else"));
        assert_eq!(item.title, "Mine");
        assert!(item.fork("f", None).title_locked);
    }

    /// Forking in place must not claim the parent's tree: `worktree_name` is what
    /// settling and deleting act on, so a fork carrying it would take the
    /// directory out from under the session still working in it.
    #[test]
    fn forking_in_place_inherits_the_tree_without_owning_it() {
        let mut parent = SessionIndexItem::new(
            "parent",
            Harness::ClaudeCode,
            "/p/.claude/worktrees/wt",
            "/p",
            Some("wt"),
            None,
            "add the PR panel",
            ModelId::new("opus"),
            Some(Effort::High),
            ApprovalPolicy::Auto,
            false,
            None,
        );
        parent.archived = true;
        parent.pinned = true;
        parent.status = SessionStatus::Completed;

        let fork = parent.fork("child", None);

        assert_eq!(fork.cwd, parent.cwd, "the fork runs where the parent does");
        assert_eq!(fork.branch, parent.branch, "so its PR tab finds the branch");
        assert_eq!(fork.worktree_name, None, "but it does not own the tree");
        assert_eq!(fork.fork_from.as_deref(), Some("parent"));

        // How the agent runs is inherited; this session's own history is not.
        assert_eq!(fork.model, parent.model);
        assert_eq!(fork.effort, parent.effort);
        assert_eq!(fork.permission_mode, parent.permission_mode);
        assert_eq!(fork.status, SessionStatus::Idle);
        assert!(!fork.archived, "a fork is new work, not settled work");
        assert!(!fork.pinned);
    }

    /// A relocated session's `cwd` is the shared checkout, so git's HEAD there
    /// names whatever else is going on in it rather than where this session's
    /// work lands. A fork in place inherits that footing exactly, and dropping
    /// the flag would take its PR tab with it.
    #[test]
    fn forking_a_relocated_session_in_place_keeps_its_branch_authoritative() {
        let mut parent = SessionIndexItem::new(
            "parent",
            Harness::ClaudeCode,
            "/p",
            "/p",
            Some("wt"),
            None,
            "add the PR panel",
            ModelId::new("opus"),
            None,
            ApprovalPolicy::Auto,
            false,
            None,
        );
        parent.worktree_name = None;
        parent.worktree_removed = true;

        let here = parent.fork("child", None);
        assert!(here.worktree_removed);
        assert_eq!(here.branch.as_deref(), Some("worktree-wt"));

        // A tree of its own, so HEAD in it is the honest answer again.
        let elsewhere = parent.fork("child", Some("bold-otter"));
        assert!(!elsewhere.worktree_removed);
    }

    /// The four cases `sessionBranch` in `pr.ts` is tested on, so `--from` and
    /// the PR tab cannot come to disagree about which branch a session is on.
    #[test]
    fn a_sessions_branch_reads_the_same_way_the_pr_tab_reads_it() {
        let worktree = SessionIndexItem::new(
            "a",
            Harness::ClaudeCode,
            "/p/.claude/worktrees/calm-owl",
            "/p",
            Some("calm-owl"),
            Some("main"),
            "hi",
            ModelId::new("opus"),
            None,
            ApprovalPolicy::Auto,
            false,
            None,
        );
        // The name the CLI mints, which `new` already wrote into the field.
        assert_eq!(
            session_branch(&worktree, None, None).as_deref(),
            Some("worktree-calm-owl")
        );
        // Git's own reading outranks the guess: anything checking out another
        // branch inside the tree leaves the record describing one it left.
        assert_eq!(
            session_branch(&worktree, Some("fix/thing"), Some("main")).as_deref(),
            Some("fix/thing")
        );

        let plain = SessionIndexItem::new(
            "b",
            Harness::ClaudeCode,
            "/p",
            "/p",
            None,
            Some("feature"),
            "hi",
            ModelId::new("opus"),
            None,
            ApprovalPolicy::Auto,
            false,
            None,
        );
        assert_eq!(session_branch(&plain, None, None).as_deref(), Some("feature"));

        // Relocated: `cwd` is the shared project root, so HEAD there answers
        // what that checkout is on and never where this session's work landed.
        let mut settled = worktree.clone();
        settled.worktree_name = None;
        settled.cwd = settled.project_path.clone();
        settled.worktree_removed = true;
        assert_eq!(
            session_branch(&settled, Some("main"), Some("main")).as_deref(),
            Some("worktree-calm-owl")
        );

        // Merged, branch deleted, HEAD back on the default one: the record is
        // still where the work landed. Another feature branch is HEAD's to say.
        assert_eq!(
            session_branch(&plain, Some("main"), Some("main")).as_deref(),
            Some("feature")
        );
        assert_eq!(
            session_branch(&plain, Some("next"), Some("main")).as_deref(),
            Some("next")
        );
    }

    /// A session started on `main` that branches takes the branch, and going
    /// back to `main` after the merge does not take it away (CBN-56).
    #[test]
    fn a_turn_ending_off_the_default_branch_moves_the_record() {
        let session = |branch: &str, worktree: Option<&str>| {
            SessionIndexItem::new(
                "a",
                Harness::ClaudeCode,
                "/p",
                "/p",
                worktree,
                Some(branch),
                "hi",
                ModelId::new("opus"),
                None,
                ApprovalPolicy::Auto,
                false,
                None,
            )
        };

        let on_main = session("main", None);
        assert!(adopts_branch(&on_main, "cbn-55", Some("main")));
        assert!(!adopts_branch(&on_main, "main", Some("main")));

        let branched = session("cbn-55", None);
        assert!(!adopts_branch(&branched, "main", Some("main")));
        assert!(adopts_branch(&branched, "cbn-56", Some("main")));
        // No remote to name a default branch: any move is taken.
        assert!(adopts_branch(&branched, "main", None));

        // Its branch is the CLI's, rebuilt from the worktree name in `pr.ts`.
        assert!(!adopts_branch(&session("main", Some("calm-owl")), "cbn-55", Some("main")));

        let mut relocated = session("worktree-calm-owl", None);
        relocated.worktree_removed = true;
        assert!(!adopts_branch(&relocated, "cbn-55", Some("main")));
    }

    /// A fork is a copy, so it sits exactly where the original sits: beside its
    /// source under the same parent, at the same depth. Resetting this would
    /// surface the copy at the top level and let it spawn where the session it
    /// copied could not — a depth cap a copy could walk around.
    #[test]
    fn a_fork_keeps_its_source_place_in_the_spawn_chain() {
        let mut spawned = SessionIndexItem::new(
            "spawned",
            Harness::ClaudeCode,
            "/p",
            "/p",
            None,
            None,
            "work the issue",
            ModelId::new("opus"),
            None,
            ApprovalPolicy::Auto,
            false,
            Some("orchestrator"),
        );
        assert_eq!(spawned.parent_session_id.as_deref(), Some("orchestrator"));

        let fork = spawned.fork("child", None);
        assert_eq!(
            fork.parent_session_id.as_deref(),
            Some("orchestrator"),
            "the copy is a sibling of its source, not a root"
        );

        // A session nobody spawned forks to one nobody spawned.
        spawned.parent_session_id = None;
        assert_eq!(spawned.fork("child", None).parent_session_id, None);
    }

    #[test]
    fn forking_into_a_worktree_takes_a_tree_and_branch_of_its_own() {
        let parent = SessionIndexItem::new(
            "parent",
            Harness::ClaudeCode,
            "/p",
            "/p",
            None,
            Some("main"),
            "add the PR panel",
            ModelId::new("opus"),
            None,
            ApprovalPolicy::Auto,
            false,
            None,
        );

        let fork = parent.fork("child", Some("bold-otter"));

        assert_eq!(fork.cwd, worktree_path("/p", "bold-otter"));
        assert_eq!(fork.project_path, "/p", "it still groups under the project");
        assert_eq!(fork.worktree_name.as_deref(), Some("bold-otter"));
        assert_eq!(fork.branch.as_deref(), Some("worktree-bold-otter"));
    }

    /// The suffix is the whole point of the title, so truncation takes its room
    /// from the parent's text rather than from the mark.
    #[test]
    fn a_long_title_keeps_its_fork_mark() {
        let long = "a".repeat(80);
        let title = fork_title(&long);

        assert!(title.ends_with(" (fork)"), "{title}");
        assert_eq!(title.chars().count(), 60);
        assert_eq!(fork_title("short"), "short (fork)");
    }

    /// Forking a fork must not stack the mark — nothing here tracks lineage, so
    /// counting generations in the title would promise more than the feature
    /// keeps.
    #[test]
    fn forking_a_fork_keeps_one_suffix_not_two() {
        assert_eq!(fork_title("Add PR panel (fork)"), "Add PR panel (fork)");
        assert_eq!(
            fork_title(&fork_title("Add PR panel")),
            "Add PR panel (fork)"
        );
    }

    #[tokio::test]
    async fn a_fork_copies_chat_attachments_and_leaves_gallery_outputs_with_their_creator() {
        let root = std::env::temp_dir().join(format!("carbon-fork-gallery-{}", Uuid::new_v4()));
        let parent = root.join("parent");
        let fork = root.join("fork");
        fs::create_dir_all(parent.join("generated")).await.unwrap();
        fs::write(parent.join("reference.png"), b"reference").await.unwrap();
        fs::write(parent.join("generated/poster.png"), b"poster").await.unwrap();
        copy_dir(&parent, &fork, true).await.unwrap();
        assert_eq!(fs::read(fork.join("reference.png")).await.unwrap(), b"reference");
        assert!(!fork.join("generated").exists());
        fs::remove_dir_all(root).await.unwrap();
    }

    /// A fork's log has to stand on its own. Both rewrites are about outliving
    /// the parent: events still naming it would put one log's worth of history
    /// under two session ids, and an image still pointing into its attachment
    /// directory goes blank the moment the parent is deleted.
    #[test]
    fn a_copied_log_belongs_to_the_fork_that_replays_it() {
        let from_dir = Path::new("/home/.carbon/attachments/parent");
        let to_dir = Path::new("/home/.carbon/attachments/child");

        let image = |path: &str| ImageRef {
            path: Some(path.to_string()),
            url: None,
            mime_type: None,
        };
        let event = |payload| AgentEvent {
            id: "e1".into(),
            session_id: "parent".into(),
            harness: Harness::ClaudeCode,
            seq: 0,
            ts: "t".into(),
            turn_id: None,
            subagent: None,
            payload,
        };

        let mut events = vec![
            event(AgentEventPayload::UserMessage {
                text: "look at this".into(),
                annotations: vec![],
                images: vec![image("/home/.carbon/attachments/parent/a.png")],
                issues: vec![],
                mcp_servers: vec![],
                baseline: None,
                queued: false,
                from: None,
                cwd: None,
            }),
            // Already carried a cwd, so this copy is a fork of a fork. The
            // first ancestor to record one is the tree the message was
            // actually written in, and it has to survive every copy after.
            event(AgentEventPayload::UserMessage {
                text: "and this".into(),
                annotations: vec![],
                images: vec![],
                issues: vec![],
                mcp_servers: vec![],
                baseline: None,
                queued: false,
                from: None,
                cwd: Some("/repo/grandparent".into()),
            }),
            event(AgentEventPayload::ToolCallCompleted {
                call_id: "c1".into(),
                result: ToolResult {
                    surface: Some(crate::events::ToolSurface::Browser {
                        frame: Some("/home/.carbon/attachments/parent/browser-1.jpg".into()),
                        url: None,
                        title: None,
                    }),
                    text: "shot".into(),
                    is_error: false,
                    structured: None,
                    exit_code: None,
                    duration_ms: None,
                    images: vec![
                        image("/home/.carbon/attachments/parent/b.png"),
                        // Not ours to move: an image the archive never took.
                        image("/tmp/elsewhere.png"),
                    ],
                },
            }),
        ];

        repoint_events(&mut events, "child", from_dir, to_dir, "/repo/parent");

        assert!(events.iter().all(|e| e.session_id == "child"));

        // The prompt keeps naming the tree it was typed in, so an `@mention`
        // copied into a fork's own worktree does not resolve against the
        // fork's copy of the same file.
        assert!(matches!(
            &events[0].payload,
            AgentEventPayload::UserMessage { cwd: Some(cwd), .. } if cwd == "/repo/parent"
        ));
        assert!(matches!(
            &events[1].payload,
            AgentEventPayload::UserMessage { cwd: Some(cwd), .. } if cwd == "/repo/grandparent"
        ));

        let paths: Vec<_> = events
            .iter_mut()
            .flat_map(|e| e.payload.images_mut().to_vec())
            .filter_map(|i| i.path)
            .collect();
        assert_eq!(
            paths,
            vec![
                "/home/.carbon/attachments/child/a.png",
                "/home/.carbon/attachments/child/b.png",
                "/tmp/elsewhere.png",
            ]
        );

        // The browser card's picture moves with the images.
        assert!(matches!(
            &events[2].payload,
            AgentEventPayload::ToolCallCompleted { result, .. } if matches!(
                &result.surface,
                Some(crate::events::ToolSurface::Browser { frame: Some(f), .. })
                    if f == "/home/.carbon/attachments/child/browser-1.jpg"
            )
        ));
    }

    /// A worktree session records the branch the CLI is about to make, not the
    /// base it forks from — which is why `relocate_session_to_project` keeps
    /// the field. It is the only place the PR's branch survives once the tree
    /// and the local branch are deleted.
    #[test]
    fn a_worktree_session_records_the_branch_its_work_lands_on() {
        let item = SessionIndexItem::new(
            "a",
            Harness::ClaudeCode,
            "/p/.claude/worktrees/calm-owl",
            "/p",
            Some("calm-owl"),
            Some("main"),
            "hi",
            ModelId::new("opus"),
            None,
            ApprovalPolicy::Auto,
            false,
            None,
        );

        assert_eq!(item.branch.as_deref(), Some("worktree-calm-owl"));
        assert!(!item.worktree_removed);
    }

    /// Entries written before the field existed have to read as sessions that
    /// still own their directory, or every worktree session predating it starts
    /// ignoring a HEAD that is genuinely its own.
    #[test]
    fn an_index_entry_without_the_flag_reads_as_a_tree_still_there() {
        let item: SessionIndexItem = serde_json::from_value(serde_json::json!({
            "sessionId": "a",
            "harness": "claude_code",
            "cwd": "/p/.claude/worktrees/calm-owl",
            "projectPath": "/p",
            "branch": "worktree-calm-owl",
            "worktreeName": "calm-owl",
            "title": "hi",
            "created": "2026-01-01T00:00:00Z",
            "modified": "2026-01-01T00:00:00Z",
            "archived": false,
            "pinned": false,
        }))
        .unwrap();

        assert!(!item.worktree_removed);
    }

    /// The flag arrived after the removal path already worked, so trees settled
    /// before it have to be recognised by the shape relocation leaves: no
    /// worktree name, `cwd` back at the project root, and a branch still
    /// carrying the prefix only `new` mints. Without this those sessions keep
    /// reading the shared checkout's HEAD and keep losing their PR tab.
    #[test]
    fn a_tree_settled_before_the_flag_existed_is_recognised_by_its_shape() {
        let session = |cwd: &str, branch: Option<&str>, worktree: Option<&str>| {
            SessionIndexItem::new(
                "a",
                Harness::ClaudeCode,
                cwd,
                "/p",
                worktree,
                branch,
                "hi",
                ModelId::new("opus"),
                None,
                ApprovalPolicy::Auto,
                false,
                None,
            )
        };

        let mut items = vec![
            // Relocated: the tree is gone and the branch is all that is left.
            session("/p", Some("worktree-calm-owl"), None),
            // Still in its tree — its own HEAD is the right thing to read.
            session("/p/.claude/worktrees/calm-owl", None, Some("calm-owl")),
            // Never had one.
            session("/p", Some("main"), None),
        ];

        let on_disk = |dir: &str| dir == "/p" || dir == "/p/.claude/worktrees/calm-owl";

        assert!(mark_relocated(&mut items, on_disk));
        assert!(items[0].worktree_removed);
        assert!(!items[1].worktree_removed);
        assert!(!items[2].worktree_removed);

        assert!(
            !mark_relocated(&mut items, on_disk),
            "a second pass must report nothing to write"
        );
    }

    /// A tree removed by anything but Carbon's own delete leaves `cwd` naming a
    /// directory that is gone, and every `git` and `gh` the session runs then
    /// fails with ENOENT before the binary is reached — which reaches the
    /// reader as the PR panel saying it could not run `gh` while the sidebar's
    /// mark for the same session, read in the project root, is fine.
    #[test]
    fn a_cwd_that_no_longer_exists_moves_back_to_the_project() {
        let session = |cwd: &str, project: &str, worktree: Option<&str>| {
            SessionIndexItem::new(
                "a",
                Harness::ClaudeCode,
                cwd,
                project,
                worktree,
                Some("worktree-calm-owl"),
                "hi",
                ModelId::new("opus"),
                None,
                ApprovalPolicy::Auto,
                false,
                None,
            )
        };

        let mut items = vec![
            // The tree went without the index hearing about it.
            session("/p/.claude/worktrees/calm-owl", "/p", Some("calm-owl")),
            // `carbon new` recorded the caller's own worktree as the project, so
            // both fields dangle and only the shape says where the repo is.
            session(
                "/p/.claude/worktrees/gone",
                "/p/.claude/worktrees/gone",
                None,
            ),
            // The project is unreachable, not deleted — leave it alone.
            session("/elsewhere/.claude/worktrees/calm-owl", "/elsewhere", None),
        ];

        assert!(mark_relocated(&mut items, |dir| dir == "/p"));

        for item in &items[..2] {
            assert_eq!(item.cwd, "/p");
            assert_eq!(item.project_path, "/p");
            assert_eq!(item.worktree_name, None);
            assert!(item.worktree_removed);
            assert_eq!(item.branch.as_deref(), Some("worktree-calm-owl"));
        }

        assert_eq!(items[2].cwd, "/elsewhere/.claude/worktrees/calm-owl");
        assert!(!items[2].worktree_removed);

        assert!(
            !mark_relocated(&mut items, |dir| dir == "/p"),
            "a second pass must report nothing to write"
        );
    }

    /// Carbon's own delete used to set `cwd = project_path` flat, so a session
    /// whose project was the caller's tree landed in that caller's checkout —
    /// and the backfill could never heal it, since the result exists.
    #[test]
    fn a_project_root_is_never_a_worktree_we_manage() {
        assert_eq!(project_root_of("/repo/.claude/worktrees/caller"), "/repo");
        assert_eq!(project_root_of("/repo"), "/repo");
        assert_eq!(
            project_root_of("/home/me/.claude/worktrees/proj/subrepo"),
            "/home/me/.claude/worktrees/proj/subrepo"
        );
    }

    /// A path is only a worktree Carbon manages where `<name>` is a direct child,
    /// so an ordinary repository that happens to sit below such a segment is
    /// left to speak for itself rather than redirected to an ancestor.
    #[test]
    fn only_a_direct_child_of_the_worktrees_dir_is_one_of_ours() {
        assert_eq!(worktree_root_of("/repo/.claude/worktrees/calm-owl"), Some("/repo"));
        assert_eq!(worktree_root_of("/repo/.claude/worktrees/calm-owl/"), Some("/repo"));

        // A repository of its own that merely lives below the segment.
        assert_eq!(worktree_root_of("/home/me/.claude/worktrees/proj/subrepo"), None);
        // A tree made inside a tree: no direct child of the outermost repo.
        assert_eq!(
            worktree_root_of("/repo/.claude/worktrees/caller/.claude/worktrees/mine"),
            None
        );
        assert_eq!(worktree_root_of("/repo/.claude/worktrees/"), None);
        assert_eq!(worktree_root_of("/repo"), None);
    }

    /// The caller's worktree recorded as the project is usually a *live*
    /// session's checkout, so taking `project_path` at its word would put two
    /// sessions in one directory — the one thing a worktree per session exists
    /// to prevent. The repo above it is the answer even though the recorded
    /// project is right there on disk.
    #[test]
    fn a_repair_never_lands_in_another_sessions_worktree() {
        let mut items = vec![SessionIndexItem::new(
            "a",
            Harness::ClaudeCode,
            "/repo/.claude/worktrees/caller/.claude/worktrees/mine",
            "/repo/.claude/worktrees/caller",
            None,
            Some("worktree-mine"),
            "hi",
            ModelId::new("opus"),
            None,
            ApprovalPolicy::Auto,
            false,
            None,
        )];

        // The caller is still working in its own tree; only ours has gone.
        let on_disk = |dir: &str| dir == "/repo" || dir == "/repo/.claude/worktrees/caller";

        assert!(mark_relocated(&mut items, on_disk));
        assert_eq!(items[0].cwd, "/repo");
        assert_eq!(items[0].project_path, "/repo");
    }

    #[test]
    fn snapshot_flattens_index_fields_beside_events() {
        let item = SessionIndexItem::new(
            "a",
            Harness::ClaudeCode,
            "/p",
            "/p",
            None,
            Some("main"),
            "hi",
            ModelId::new("opus"),
            Some(Effort::High),
            ApprovalPolicy::Auto,
            false,
            None,
        );
        let json = serde_json::to_value(SessionSnapshot {
            index_item: item,
            events: vec![],
            older_before: None,
            tail_baseline: None,
        })
        .unwrap();

        assert_eq!(json["sessionId"], "a");
        assert_eq!(json["status"], "idle");
        assert!(json["events"].is_array());
        assert!(
            json.get("indexItem").is_none(),
            "must stay flat for the generated TS type"
        );
    }

    /// The two harnesses number subagents differently and one rule has to serve
    /// both. Claude Code restarts a subagent at 0 in this same log, so reading
    /// the last line reset a resumed session to 0 and every event after sorted
    /// above the whole history — the transcript looked like the reply had never
    /// arrived. Codex numbers its subagent lines through the main counter, so
    /// skipping them would hand the same `seq` out twice.
    #[test]
    fn resumes_past_a_subagent_that_settled_last() {
        let claude = concat!(
            r#"{"seq":41,"subagent":null,"payload":{"type":"turn_completed"}}"#,
            "\n",
            r#"{"seq":0,"subagent":{"id":"toolu_1","label":null},"payload":{"type":"subagent_completed"}}"#,
            "\n",
        );

        assert_eq!(max_seq(claude), Some(41));

        let codex = concat!(
            r#"{"seq":41,"subagent":null,"payload":{"type":"turn_completed"}}"#,
            "\n",
            r#"{"seq":42,"subagent":{"id":"t_1","label":null},"payload":{"type":"subagent_completed"}}"#,
            "\n",
        );

        assert_eq!(
            max_seq(codex),
            Some(42),
            "Codex numbers a subagent line through the main counter"
        );

        assert_eq!(max_seq(""), None);
    }
}

#[cfg(test)]
mod page_tests {
    use super::*;

    struct CountedFile {
        inner: std::io::Cursor<Vec<u8>>,
        read: usize,
        ranges: Vec<(u64, u64)>,
    }

    impl tokio::io::AsyncRead for CountedFile {
        fn poll_read(mut self: std::pin::Pin<&mut Self>, cx: &mut std::task::Context<'_>, buf: &mut tokio::io::ReadBuf<'_>) -> std::task::Poll<std::io::Result<()>> {
            let before = buf.filled().len();
            let start = self.inner.position();
            let result = std::pin::Pin::new(&mut self.inner).poll_read(cx, buf);
            self.read += buf.filled().len() - before;
            let end = self.inner.position();
            if end > start { self.ranges.push((start, end)); }
            result
        }
    }

    impl tokio::io::AsyncSeek for CountedFile {
        fn start_seek(mut self: std::pin::Pin<&mut Self>, position: std::io::SeekFrom) -> std::io::Result<()> {
            std::pin::Pin::new(&mut self.inner).start_seek(position)
        }
        fn poll_complete(mut self: std::pin::Pin<&mut Self>, cx: &mut std::task::Context<'_>) -> std::task::Poll<std::io::Result<u64>> {
            std::pin::Pin::new(&mut self.inner).poll_complete(cx)
        }
    }

    #[tokio::test]
    async fn small_tail_starts_small_and_growth_never_rereads_bytes() {
        let log: String = (0..1000).flat_map(|seq| [prompt(seq * 2, false), text(seq * 2 + 1, false)]).collect();
        let len = log.len() as u64;
        let mut file = CountedFile { inner: std::io::Cursor::new(log.into_bytes()), read: 0, ranges: Vec::new() };
        let page = read_page(&mut file, len, 2).await.unwrap();
        assert_eq!(page.events.len(), 4);
        assert_eq!(file.read, 16 * 1024);
        file.read = 0;
        file.ranges.clear();
        let page = read_page(&mut file, len, u32::MAX).await.unwrap();
        assert_eq!(page.events.len(), REPLAY_EVENTS);
        assert!(file.ranges.windows(2).all(|pair| pair[1].1 <= pair[0].0));
        assert!(file.read < REPLAY_BYTES);
    }

    #[tokio::test]
    async fn short_turn_replay_uses_the_event_budget_not_the_eight_turn_tail() {
        let log: String = (0..20).map(|seq| prompt(seq, false)).collect();
        let mut file = std::io::Cursor::new(log.as_bytes());
        let result = recovery(read_page(&mut file, log.len() as u64, u32::MAX).await.unwrap(), &HashSet::from(["e0".into()]));
        assert!(!result.reset);
        assert_eq!(result.events.len(), 19);
    }

    #[tokio::test]
    async fn a_truncated_long_turn_keeps_its_prompt_baseline_as_context() {
        let prompt = prompt(0, false).replace("\"baseline\":null", "\"baseline\":\"before\"");
        let log = prompt + &(1..2000).map(|seq| text(seq, false)).collect::<String>();
        let mut file = std::io::Cursor::new(log.as_bytes());
        let page = read_page(&mut file, log.len() as u64, 8).await.unwrap();
        assert_eq!(page.events.len(), REPLAY_EVENTS);
        assert!(page.events.iter().all(|e| !matches!(e.payload, AgentEventPayload::UserMessage { .. })));
        let context = read_tail_baseline(&mut file, page.older_before.unwrap()).await.unwrap().unwrap();
        assert_eq!(context.prompt_id, "e0");
        assert_eq!(context.baseline.as_deref(), Some("before"));
    }

    #[tokio::test]
    async fn short_turns_replay_past_eight_and_truncated_turn_keeps_its_baseline() {
        let log: String = (0..20).map(|seq| prompt(seq, false)).collect();
        let mut file = std::io::Cursor::new(log.as_bytes());
        let read = read_page(&mut file, log.len() as u64, u32::MAX).await.unwrap();
        let recovered = recovery(read, &HashSet::from(["e0".into()]));
        assert!(!recovered.reset);
        assert_eq!(recovered.events.len(), 19);

        let mut prompt: Value = serde_json::from_str(&prompt(0, false)).unwrap();
        prompt["payload"]["baseline"] = serde_json::json!("baseline-tree");
        let log = format!("{prompt}\n") + &(1..1400).map(|seq| text(seq, false)).collect::<String>();
        let mut file = std::io::Cursor::new(log.as_bytes());
        let page = read_page(&mut file, log.len() as u64, u32::MAX).await.unwrap();
        assert_eq!(page.events.len(), REPLAY_EVENTS);
        let baseline = read_tail_baseline(&mut file, page.older_before.unwrap()).await.unwrap().unwrap();
        assert_eq!(baseline.prompt_id, "e0");
        assert_eq!(baseline.baseline.as_deref(), Some("baseline-tree"));
    }

    #[tokio::test]
    async fn an_oversized_log_event_returns_an_error_before_it_becomes_an_outgoing_frame() {
        let log = line(0, false, serde_json::json!({ "type": "assistant_text", "text": "x".repeat(LOG_WINDOW_CAP + 1024) }));
        let mut file = std::io::Cursor::new(log.as_bytes());
        let error = read_page(&mut file, log.len() as u64, u32::MAX).await.unwrap_err();
        assert!(error.to_string().contains("63 MiB page limit"));
    }

    #[test]
    fn encoded_accounting_does_not_assume_legacy_log_bytes_match_the_current_shape() {
        let raw = line(0, false, serde_json::json!({ "type": "assistant_text", "text": "x" }));
        let event: AgentEvent = serde_json::from_str(&raw).unwrap();
        let events = vec![event];
        let encoded = serde_json::to_vec(&events).unwrap();
        assert!(encoded_within(&events, encoded.len()));
        assert!(!encoded_within(&events, encoded.len() - 1));
        assert!(encoded.len() > raw.len(), "defaults missing from legacy log lines enlarge the current encoding");
    }

    #[tokio::test]
    #[ignore = "reconnect measurement; run with --ignored --nocapture"]
    async fn measure_reconnect_baseline() {
        for (count, size) in [(256, 1024), (4096, 1024), (1024, 16 * 1024), (8, 2 * 1024 * 1024)] {
            let log: String = (0..count).map(|seq| line(seq, false, serde_json::json!({
                "type": "assistant_text", "text": "x".repeat(size),
            }))).collect();
            let held = HashSet::from(["e0".to_string()]);
            let mut file = std::io::Cursor::new(log.as_bytes());
            let start = std::time::Instant::now();
            let (events, _) = read_back(&mut file, log.len() as u64, 64 * 1024, |buf, top| after_held(buf, top, &held))
                .await.unwrap().unwrap();
            let bytes = serde_json::to_vec(&events).unwrap().len();
            eprintln!("baseline: events={} payload_bytes={bytes} elapsed_ms={:.2} crew32_bytes={}", events.len(), start.elapsed().as_secs_f64() * 1000., bytes * 32);
            let start = std::time::Instant::now();
            let page = read_page(&mut file, log.len() as u64, 8).await.unwrap();
            let recovered = recovery(page, &held);
            let bytes = serde_json::to_vec(&recovered).unwrap().len();
            eprintln!("bounded: events={} reset={} payload_bytes={bytes} elapsed_ms={:.2} crew32_bytes={}", recovered.events.len(), recovered.reset, start.elapsed().as_secs_f64() * 1000., bytes * 32);
        }
    }

    #[tokio::test]
    async fn recovery_resets_at_event_budget_and_pages_the_entire_gap() {
        let log: String = (0..1400).map(|seq| text(seq, false)).collect();
        let mut file = std::io::Cursor::new(log.as_bytes());
        let mut end = log.len() as u64;
        let tail = read_page(&mut file, end, 8).await.unwrap();
        assert_eq!(tail.events.len(), REPLAY_EVENTS);
        let recovered = recovery(tail, &HashSet::from(["e0".into()]));
        assert!(recovered.reset);
        assert!(serde_json::to_vec(&recovered.events).unwrap().len() <= REPLAY_BYTES);
        let mut all: Vec<_> = recovered.events.iter().map(|e| e.seq).collect();
        let mut before = recovered.older_before;
        while let Some(at) = before {
            assert!(at < end);
            end = at;
            let page = read_page(&mut file, end, 16).await.unwrap();
            let mut earlier: Vec<_> = page.events.iter().map(|e| e.seq).collect();
            earlier.extend(all);
            all = earlier;
            before = page.older_before;
        }
        assert_eq!(all, (0..1400).collect::<Vec<_>>());
    }

    #[tokio::test]
    async fn recovery_uses_bytes_and_keeps_a_large_single_event_pageable() {
        let log: String = (0..40).map(|seq| line(seq, false, serde_json::json!({
            "type": "assistant_text", "text": "é\n".repeat(64 * 1024),
        }))).collect();
        let mut file = std::io::Cursor::new(log.as_bytes());
        let tail = read_page(&mut file, log.len() as u64, 8).await.unwrap();
        assert!(tail.events.len() < 40);
        assert!(serde_json::to_vec(&tail.events).unwrap().len() <= REPLAY_BYTES);
        assert!(recovery(tail, &HashSet::from(["e0".into()])).reset);

        let log = prompt(0, false) + &line(1, false, serde_json::json!({
            "type": "assistant_text", "text": "x".repeat(REPLAY_BYTES * 2),
        }));
        let mut file = std::io::Cursor::new(log.as_bytes());
        let tail = read_page(&mut file, log.len() as u64, 8).await.unwrap();
        assert_eq!(tail.events.len(), 1);
        assert_eq!(tail.events[0].seq, 1);
        assert_eq!(tail.older_before, Some(prompt(0, false).len() as u64));
        let older = read_page(&mut file, tail.older_before.unwrap(), 8).await.unwrap();
        assert_eq!(older.events[0].seq, 0);
        assert_eq!(older.older_before, None);
    }

    #[tokio::test]
    async fn recovery_joins_on_ids_even_when_a_subagent_restarts_seq() {
        let subagent = text(0, true).replace("\"id\":\"e0\"", "\"id\":\"sub0\"");
        let log = prompt(0, false) + &text(1, false) + &subagent + &text(2, false);
        let mut file = std::io::Cursor::new(log.as_bytes());
        let tail = read_page(&mut file, log.len() as u64, 8).await.unwrap();
        let recovered = recovery(tail, &HashSet::from(["sub0".into(), "unlogged".into()]));
        assert!(!recovered.reset);
        assert_eq!(recovered.events.iter().map(|e| e.seq).collect::<Vec<_>>(), [2]);
        let tail = read_page(&mut file, log.len() as u64, 8).await.unwrap();
        let recovered = recovery(tail, &HashSet::from(["e2".into()]));
        assert!(!recovered.reset);
        assert!(recovered.events.is_empty());
    }

    fn line(seq: u64, subagent: bool, payload: Value) -> String {
        let mut event = serde_json::json!({
            "id": format!("e{seq}"), "sessionId": "s", "harness": "claude_code",
            "seq": seq, "ts": "t", "turnId": null, "subagent": null, "payload": payload,
        });
        if subagent {
            event["subagent"] = serde_json::json!({ "id": "call", "label": null });
        }
        format!("{event}\n")
    }

    fn prompt(seq: u64, queued: bool) -> String {
        line(seq, false, serde_json::json!({
            "type": "user_message", "text": "hi \"type\":\"user_message\"", "images": [],
            "issues": [], "baseline": null, "queued": queued, "from": null, "cwd": null,
        }))
    }

    fn text(seq: u64, subagent: bool) -> String {
        line(seq, subagent, serde_json::json!({ "type": "assistant_text", "text": "x".repeat(40) }))
    }

    /// A queued prompt and a subagent's prompt cut no turn, matching
    /// `buildTranscript`; neither does a prompt's text quoting the marker.
    #[test]
    fn cuts_where_the_transcript_does() {
        let lines = [
            prompt(0, false),
            text(1, false),
            prompt(2, true),
            line(3, true, serde_json::from_str::<Value>(&prompt(3, false)).unwrap()["payload"].clone()),
            prompt(4, false),
            text(5, false),
        ];
        let buf = lines.concat();
        let at = |i: usize| lines[..i].iter().map(String::len).sum::<usize>();

        assert_eq!(turn_cut(buf.as_bytes(), true, 1), Some(at(4)));
        assert_eq!(turn_cut(buf.as_bytes(), true, 2), Some(0));
        assert_eq!(turn_cut(buf.as_bytes(), true, 3), None);
        // Not the top of the file, so the first line may be a fragment.
        assert_eq!(turn_cut(&buf.as_bytes()[1..], false, 2), None);
    }

    /// Pages walked back from the end, through chunks far smaller than a line,
    /// put the whole log back together in order and stop at the top.
    #[tokio::test]
    async fn pages_back_to_the_first_prompt() {
        let log: String = (0..5u64).flat_map(|t| [prompt(t * 2, false), text(t * 2 + 1, t == 2)]).collect();
        let mut file = std::io::Cursor::new(log.clone().into_bytes());

        let mut seqs = Vec::new();
        let mut end = log.len() as u64;
        let mut pages = 0;
        loop {
            let page = read_page(&mut file, end, 2).await.unwrap();
            pages += 1;
            let mut these: Vec<u64> = page.events.iter().map(|e| e.seq).collect();
            these.extend(seqs);
            seqs = these;
            match page.older_before {
                Some(before) => end = before,
                None => break,
            }
        }

        assert_eq!(pages, 3);
        assert_eq!(seqs, (0..10).collect::<Vec<_>>());
    }

    /// A kept copy gets back what follows the newest event it holds, whatever
    /// older ids it also names, and nothing where none of them were logged.
    #[tokio::test]
    async fn reads_only_what_follows_the_newest_held_event() {
        let events: Vec<String> = (0..6u64).map(|t| prompt(t, false)).collect();
        let log: String = events.concat();
        let id = |line: &str| serde_json::from_str::<Value>(line).unwrap()["id"].as_str().unwrap().to_owned();
        let since = |held: &[String]| {
            let mut file = std::io::Cursor::new(log.clone().into_bytes());
            let held: HashSet<String> = held.iter().cloned().collect();
            let len = log.len() as u64;
            async move {
                let recovered = recovery(read_page(&mut file, len, 8).await.unwrap(), &held);
                (!recovered.reset).then(|| recovered.events.iter().map(|e| e.seq).collect::<Vec<_>>())
            }
        };

        assert_eq!(since(&[id(&events[1]), id(&events[3]), "unlogged".into()]).await, Some(vec![4, 5]));
        assert_eq!(since(&[id(&events[5])]).await, Some(vec![]));
        assert_eq!(since(&["unlogged".into()]).await, None);
    }
}
