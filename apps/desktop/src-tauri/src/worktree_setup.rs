//! A repo's own worktree setup, declared in `carbon.json` at its root (#468).
//!
//! A worktree starts with nothing git ignores: no `node_modules`, no `.env`.
//! So a new worktree session copies the files the repo names from the main
//! checkout, then runs its setup command in the background. The agent starts
//! at once and is told to wait on [`STATUS_ENV`] before it installs or tests.
//! When the session settles, or before its tree is removed, the cleanup
//! command runs there.
//!
//! Status and logs live under the Carbon home, never in the worktree, where
//! the changes panel's `git add -A` snapshot would count them as the agent's
//! work.

use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering::SeqCst};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};

use crate::events::{AgentEventPayload, SetupState, SetupStep};
use crate::sink::Sink;
use crate::store::SessionIndexItem;

pub const PROJECT_FILE: &str = "carbon.json";
/// The status file's path, in the agent's environment. It holds `running`,
/// `done` or `failed`.
pub const STATUS_ENV: &str = "CARBON_SETUP_STATUS";
/// The setup log's path, in the agent's environment.
pub const LOG_ENV: &str = "CARBON_SETUP_LOG";

const SETUP_DEADLINE: Duration = Duration::from_secs(30 * 60);
/// Short, because removing a tree waits on it.
const CLEANUP_DEADLINE: Duration = Duration::from_secs(2 * 60);
/// How long a tree Claude Code makes itself (`-w`) may take to appear. It
/// fetches `origin/<default>` first, so seconds, not minutes.
const TREE_WAIT: Duration = if cfg!(test) { Duration::from_secs(2) } else { Duration::from_secs(90) };
const TAIL_LINES: usize = 20;
const TAIL_LINE_CHARS: usize = 300;
const TAIL_BYTES: u64 = 64 * 1024;

/// `carbon.json`'s `worktree` section. Unknown keys are ignored, so a repo
/// file written for a newer Carbon never fails an older one.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
pub struct WorktreeConfig {
    /// Paths relative to the repo root, files or folders, copied from the main
    /// checkout before setup runs.
    #[serde(default)]
    pub copy: Vec<String>,
    #[serde(default)]
    pub setup: Option<String>,
    #[serde(default)]
    pub cleanup: Option<String>,
}

impl WorktreeConfig {
    fn setup(&self) -> Option<&str> {
        self.setup.as_deref().map(str::trim).filter(|s| !s.is_empty())
    }

    fn cleanup(&self) -> Option<&str> {
        self.cleanup.as_deref().map(str::trim).filter(|s| !s.is_empty())
    }

    fn has_setup(&self) -> bool {
        !self.copy.is_empty() || self.setup().is_some()
    }
}

#[derive(Deserialize)]
struct ProjectFile {
    #[serde(default)]
    worktree: Option<WorktreeConfig>,
}

/// The repo's worktree config, read from the main checkout. `Ok(None)` for no
/// file or no `worktree` section. A file that does not parse is an error the
/// reader sees on the setup row, never a silent skip.
pub async fn config(project_root: &str) -> Result<Option<WorktreeConfig>> {
    let path = Path::new(project_root).join(PROJECT_FILE);
    let text = match tokio::fs::read_to_string(&path).await {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e).with_context(|| format!("could not read {}", path.display())),
    };
    let file: ProjectFile = serde_json::from_str(&text).with_context(|| format!("{PROJECT_FILE} is not valid"))?;
    Ok(file.worktree)
}

static SINK: OnceLock<Sink> = OnceLock::new();

/// Where setup rows are emitted. Set by the process that owns sessions; until
/// then rows are still written to the session's log.
pub fn install(sink: Sink) {
    let _ = SINK.set(sink);
}

fn sink() -> Sink {
    SINK.get().cloned().unwrap_or_else(|| Sink::new(|_, _| {}))
}

async fn dir(session_id: &str) -> Result<PathBuf> {
    Ok(crate::store::get_home_app_dir().await?.join("worktree-setup").join(session_id))
}

fn status_path(dir: &Path) -> PathBuf {
    dir.join("status")
}

fn log_path(dir: &Path, step: SetupStep) -> PathBuf {
    dir.join(match step {
        SetupStep::Setup => "setup.log",
        SetupStep::Cleanup => "cleanup.log",
    })
}

/// The run in flight, so a stop or a restart can close the row it opened.
fn run_path(dir: &Path) -> PathBuf {
    dir.join("run.json")
}

/// Present once cleanup has run, so a settle followed by a delete runs it once.
fn cleaned_path(dir: &Path) -> PathBuf {
    dir.join("cleaned")
}

#[derive(Serialize, Deserialize)]
struct Run {
    run_id: String,
    command: Option<String>,
}

/// The variables a session's agent is spawned with, where its worktree has a
/// setup. Read off the status file, so a respawn or resume carries them too.
pub async fn child_env(session_id: &str) -> Vec<(&'static str, String)> {
    let Ok(dir) = dir(session_id).await else { return Vec::new() };
    if !status_path(&dir).exists() {
        return Vec::new();
    }
    vec![
        (STATUS_ENV, status_path(&dir).to_string_lossy().into_owned()),
        (LOG_ENV, log_path(&dir, SetupStep::Setup).to_string_lossy().into_owned()),
    ]
}

/// A setup decided on before the agent spawns, so its status file already
/// says `running` the first time the agent looks.
pub struct Prepared {
    session_id: String,
    project_root: String,
    /// `Err` is a `carbon.json` that does not parse, reported on the row.
    config: Result<WorktreeConfig, String>,
}

/// Decides whether a new worktree session gets a setup, and marks it running.
/// `None` for a repo with nothing to set up, which changes nothing at all.
pub async fn prepare(session_id: &str, project_root: &str) -> Option<Prepared> {
    let config = match config(project_root).await {
        Ok(Some(config)) if config.has_setup() => Ok(config),
        Ok(_) => return None,
        Err(e) => Err(format!("{e:#}")),
    };
    let dir = dir(session_id).await.ok()?;
    if let Err(e) = write_status(&dir, "running").await {
        eprintln!("[worktree setup] could not write status for {session_id}: {e:#}");
        return None;
    }
    Some(Prepared { session_id: session_id.to_string(), project_root: project_root.to_string(), config })
}

async fn write_status(dir: &Path, status: &str) -> Result<()> {
    tokio::fs::create_dir_all(dir).await?;
    let path = status_path(dir);
    let tmp = dir.join("status.tmp");
    tokio::fs::write(&tmp, format!("{status}\n")).await?;
    tokio::fs::rename(&tmp, &path).await?;
    Ok(())
}

type Running = HashMap<String, (tokio::task::Id, tokio::task::AbortHandle)>;

/// Setups in flight, by session. Aborting one drops its process group, which
/// kills the command and everything it started.
fn running() -> std::sync::MutexGuard<'static, Running> {
    static RUNNING: OnceLock<Mutex<Running>> = OnceLock::new();
    RUNNING.get_or_init(Default::default).lock().unwrap_or_else(|e| e.into_inner())
}

pub fn is_running(session_id: &str) -> bool {
    running().contains_key(session_id)
}

/// Cleanups in flight, counted for [`any_running`].
static CLEANUPS: AtomicUsize = AtomicUsize::new(0);

/// Whether any setup or cleanup is running, so a server waiting to restart
/// when idle does not cut one short: a restart kills its process group.
pub fn any_running() -> bool {
    CLEANUPS.load(SeqCst) > 0 || !running().is_empty()
}

/// Starts a prepared setup when dropped. Held across a spawn, so every way out
/// of it starts the setup: after the child is in its slot, whose counter the
/// setup's rows are numbered from, and on a failed spawn too, which would
/// otherwise leave the status saying `running` for good.
pub struct StartOnDrop(Option<(Prepared, String)>);

impl StartOnDrop {
    pub fn new(prepared: Option<Prepared>, worktree: &str) -> Self {
        Self(prepared.map(|p| (p, worktree.to_string())))
    }
}

impl Drop for StartOnDrop {
    fn drop(&mut self) {
        if let Some((prepared, worktree)) = self.0.take() {
            start(prepared, worktree);
        }
    }
}

/// Runs a prepared setup in the background, once `worktree` exists. `false`
/// where one already runs in that session: two installs in one tree race, and
/// the first would lose the handle settle stops it by.
pub fn start(prepared: Prepared, worktree: String) -> bool {
    let session_id = prepared.session_id.clone();
    // Held across the spawn, so a setup that ends at once cannot clear its
    // entry before it is written, and two starts cannot both see none.
    let mut running = running();
    if running.contains_key(&session_id) {
        return false;
    }
    let task = tokio::spawn(async move {
        let id = prepared.session_id.clone();
        run_setup(prepared, PathBuf::from(worktree)).await;
        let mut running = self::running();
        if running.get(&id).is_some_and(|(task, _)| *task == tokio::task::id()) {
            running.remove(&id);
        }
    });
    running.insert(session_id, (task.id(), task.abort_handle()));
    true
}

async fn run_setup(prepared: Prepared, tree: PathBuf) {
    let Prepared { session_id, project_root, config } = prepared;
    let run_id = uuid::Uuid::now_v7().to_string();
    let Ok(dir) = dir(&session_id).await else { return };
    // A settle or delete landing during the spawn found nothing to stop yet.
    match crate::store::get_session_index_item(&session_id).await {
        Ok(Some(item)) if !item.archived => {}
        Ok(Some(_)) => return close_interrupted(&session_id, &dir, "Stopped when the session settled.").await,
        Ok(None) => return forget(&session_id).await,
        Err(e) => eprintln!("[worktree setup] could not read {session_id}'s index entry: {e:#}"),
    }
    let log = log_path(&dir, SetupStep::Setup);
    let command = config.as_ref().ok().and_then(|c| c.setup()).map(str::to_string);
    let run = Run { run_id: run_id.clone(), command: command.clone() };
    if let Ok(json) = serde_json::to_vec(&run) {
        let _ = tokio::fs::write(run_path(&dir), json).await;
    }
    let row = |state, copied: Vec<String>, tail: Vec<String>, exit_code, error| AgentEventPayload::WorktreeSetup {
        run_id: run_id.clone(),
        step: SetupStep::Setup,
        state,
        command: command.clone(),
        copied,
        tail,
        log_path: Some(log.to_string_lossy().into_owned()),
        exit_code,
        error,
    };
    note(&session_id, row(SetupState::Running, Vec::new(), Vec::new(), None, None)).await;

    let outcome = setup_steps(config, &project_root, &tree, &session_id, &log).await;
    let (state, status) = match outcome.result {
        Ok(Some(0)) => (SetupState::Done, "done"),
        _ => (SetupState::Failed, "failed"),
    };
    let (exit_code, error) = match outcome.result {
        Ok(code) => (code, None),
        Err(error) => (None, Some(error)),
    };
    if let Err(e) = write_status(&dir, status).await {
        eprintln!("[worktree setup] could not write status for {session_id}: {e:#}");
    }
    let _ = tokio::fs::remove_file(run_path(&dir)).await;
    note(&session_id, row(state, outcome.copied, tail(&log).await, exit_code, error)).await;
}

struct Outcome {
    copied: Vec<String>,
    /// The command's exit code, `None` where a signal ended it; `Err` for a
    /// setup that never got as far as an exit.
    result: Result<Option<i32>, String>,
}

async fn setup_steps(
    config: Result<WorktreeConfig, String>,
    project_root: &str,
    tree: &Path,
    session_id: &str,
    log: &Path,
) -> Outcome {
    let fail = |error: String| Outcome { copied: Vec::new(), result: Err(error) };
    let config = match config {
        Ok(config) => config,
        Err(error) => return fail(error),
    };
    if !wait_for_tree(tree).await {
        return fail(format!("The worktree never appeared at {}.", tree.display()));
    }
    if let Err(e) = tokio::fs::write(log, b"").await {
        return fail(format!("Could not write the setup log: {e}"));
    }
    let root = PathBuf::from(project_root);
    let copied = match copy_files(&root, tree, &config.copy, log).await {
        Ok(copied) => copied,
        Err(e) => return fail(format!("{e:#}")),
    };
    let Some(command) = config.setup() else {
        // Copy alone counts as a clean exit.
        return Outcome { copied, result: Ok(Some(0)) };
    };
    let env = command_env(project_root, tree, session_id);
    let result = exec(command, tree, &env, log, SETUP_DEADLINE).await;
    Outcome { copied, result }
}

/// A Claude Code worktree is made by the agent after it launches, so setup
/// waits for it. `.git` is the last thing `git worktree add` writes that a
/// command could need.
async fn wait_for_tree(tree: &Path) -> bool {
    let deadline = tokio::time::Instant::now() + TREE_WAIT;
    loop {
        if tree.join(".git").exists() {
            return true;
        }
        if tokio::time::Instant::now() >= deadline {
            return false;
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
}

fn command_env(project_root: &str, tree: &Path, session_id: &str) -> Vec<(&'static str, String)> {
    vec![
        ("CARBON_PROJECT_ROOT", project_root.to_string()),
        ("CARBON_WORKTREE_PATH", tree.to_string_lossy().into_owned()),
        ("CARBON_SESSION_ID", session_id.to_string()),
    ]
}

/// Copies each listed path that the main checkout has and the worktree lacks.
/// Never overwrites: a file already in the tree is the branch's own. Returns
/// what was copied, and writes what was skipped to the log.
async fn copy_files(root: &Path, tree: &Path, paths: &[String], log: &Path) -> Result<Vec<String>> {
    let mut copied = Vec::new();
    let mut lines = String::new();
    let root = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
    // The folder holding every worktree, this one included, which a copied
    // `.claude` would otherwise walk into and copy into itself.
    let worktrees = tree.canonicalize().ok().and_then(|t| t.parent().map(Path::to_path_buf));
    for raw in paths {
        let rel = inside_repo(raw)?;
        let (from, to) = (root.join(&rel), tree.join(&rel));
        if through_symlink(tree, &rel) {
            lines.push_str(&format!("Skipped {raw}: the worktree reaches it through a symlink.\n"));
            continue;
        }
        if tokio::fs::symlink_metadata(&from).await.is_err() {
            lines.push_str(&format!("Skipped {raw}: not in the main checkout.\n"));
            continue;
        }
        if tokio::fs::symlink_metadata(&to).await.is_ok() {
            lines.push_str(&format!("Kept {raw}: already in the worktree.\n"));
            continue;
        }
        let (f, t, skip) = (from.clone(), to.clone(), worktrees.clone());
        tokio::task::spawn_blocking(move || copy_path(&f, &t, skip.as_deref()))
            .await?
            .with_context(|| format!("could not copy {raw}"))?;
        lines.push_str(&format!("Copied {raw}.\n"));
        copied.push(raw.clone());
    }
    append(log, &lines).await;
    Ok(copied)
}

/// A relative path that cannot leave the repo: no root, no `..`.
fn inside_repo(raw: &str) -> Result<PathBuf> {
    let path = Path::new(raw.trim());
    let mut clean = PathBuf::new();
    for part in path.components() {
        match part {
            Component::Normal(p) => clean.push(p),
            Component::CurDir => {}
            _ => bail!("{raw} in {PROJECT_FILE}'s copy list is not a path inside the repo"),
        }
    }
    if clean.as_os_str().is_empty() {
        bail!("{PROJECT_FILE}'s copy list has an empty path");
    }
    Ok(clean)
}

/// Whether a directory on the way to `rel` inside the tree is a symlink, which
/// a copy would follow out of the tree: the branch decides what is committed.
fn through_symlink(tree: &Path, rel: &Path) -> bool {
    let mut at = tree.to_path_buf();
    for part in rel.parent().into_iter().flat_map(Path::components) {
        at.push(part);
        match std::fs::symlink_metadata(&at) {
            Ok(meta) if meta.file_type().is_symlink() => return true,
            Ok(_) => {}
            Err(_) => return false,
        }
    }
    false
}

fn copy_path(from: &Path, to: &Path, skip: Option<&Path>) -> std::io::Result<()> {
    if skip == Some(from) {
        return Ok(());
    }
    if let Some(parent) = to.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let meta = std::fs::symlink_metadata(from)?;
    #[cfg(unix)]
    if meta.file_type().is_symlink() {
        return std::os::unix::fs::symlink(std::fs::read_link(from)?, to);
    }
    // A link or junction needs privileges to recreate on Windows, and reads
    // as neither file nor folder, so it is left out rather than failing setup.
    #[cfg(not(unix))]
    if meta.file_type().is_symlink() {
        return Ok(());
    }
    if meta.is_dir() {
        std::fs::create_dir_all(to)?;
        for entry in std::fs::read_dir(from)? {
            let entry = entry?;
            copy_path(&entry.path(), &to.join(entry.file_name()), skip)?;
        }
        return Ok(());
    }
    std::fs::copy(from, to).map(drop)
}

async fn append(log: &Path, text: &str) {
    use tokio::io::AsyncWriteExt;
    if text.is_empty() {
        return;
    }
    if let Ok(mut file) = tokio::fs::OpenOptions::new().create(true).append(true).open(log).await {
        // A tokio write may still be in flight when `write_all` returns, so a
        // tail read straight after, or the command's own output, could pass it.
        let _ = file.write_all(text.as_bytes()).await;
        let _ = file.flush().await;
    }
}

/// Runs `command` through the user's login shell in `cwd`, output to `log`,
/// in a process group of its own. Past `deadline`, or when the task running it
/// is aborted, the whole group is killed. One that exits keeps whatever it
/// started in the background: a setup may well start a database.
async fn exec(
    command: &str,
    cwd: &Path,
    env: &[(&'static str, String)],
    log: &Path,
    deadline: Duration,
) -> Result<Option<i32>, String> {
    let out = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(log)
        .map_err(|e| format!("Could not open the log: {e}"))?;
    let err = out.try_clone().map_err(|e| format!("Could not open the log: {e}"))?;
    #[cfg(unix)]
    let mut process = {
        let mut process = crate::binpath::command(crate::binpath::login_shell());
        process.args(["-l", "-c", command]);
        process
    };
    #[cfg(windows)]
    let mut process = crate::local_servers::powershell(&format!(
        "& {{ {command} }}; if (-not $?) {{ exit 1 }}; if ($null -ne $LASTEXITCODE) {{ exit $LASTEXITCODE }}"
    ));
    process
        .current_dir(cwd)
        .envs(env.iter().map(|(k, v)| (*k, v)))
        .stdin(Stdio::null())
        .stdout(Stdio::from(out))
        .stderr(Stdio::from(err))
        .kill_on_drop(true);
    let (mut child, group) =
        crate::local_servers::ProcessTree::spawn(&mut process).map_err(|e| format!("Could not start the command: {e}"))?;
    match tokio::time::timeout(deadline, child.wait()).await {
        Err(_) => Err(format!("Still running after {} minutes, so it was stopped.", deadline.as_secs() / 60)),
        Ok(Err(e)) => Err(format!("Could not wait for the command: {e}")),
        Ok(Ok(status)) => {
            let _ = group.disarm();
            Ok(status.code())
        }
    }
}

/// The log's last lines as a terminal would show them: a progress bar's `\r`
/// redraws keep only their last frame, and colour codes are dropped.
async fn tail(log: &Path) -> Vec<String> {
    use tokio::io::{AsyncReadExt, AsyncSeekExt};
    let Ok(mut file) = tokio::fs::File::open(log).await else { return Vec::new() };
    let len = file.metadata().await.map(|m| m.len()).unwrap_or(0);
    let _ = file.seek(std::io::SeekFrom::Start(len.saturating_sub(TAIL_BYTES))).await;
    let mut bytes = Vec::new();
    let _ = file.read_to_end(&mut bytes).await;
    tail_lines(&String::from_utf8_lossy(&bytes))
}

fn tail_lines(text: &str) -> Vec<String> {
    let lines: Vec<String> = text
        .split('\n')
        .map(|line| strip_ansi(line.rsplit('\r').find(|s| !s.trim().is_empty()).unwrap_or("")))
        .map(|line| line.trim_end().to_string())
        .filter(|line| !line.is_empty())
        .map(|line| match line.char_indices().nth(TAIL_LINE_CHARS) {
            Some((cut, _)) => format!("{}…", &line[..cut]),
            None => line,
        })
        .collect();
    lines[lines.len().saturating_sub(TAIL_LINES)..].to_vec()
}

fn strip_ansi(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    let mut chars = line.chars().peekable();
    while let Some(c) = chars.next() {
        if c != '\x1b' {
            out.push(c);
            continue;
        }
        // CSI: ESC [ params final-byte. Anything else: drop ESC and the next char.
        if chars.next_if_eq(&'[').is_some() {
            for c in chars.by_ref() {
                if ('@'..='~').contains(&c) {
                    break;
                }
            }
        } else {
            chars.next();
        }
    }
    out
}

/// Files a setup row on the session's log and tells the reader. Best effort:
/// the setup itself has already happened either way.
async fn note(session_id: &str, payload: AgentEventPayload) {
    if let Err(e) = crate::session::manager().note(session_id, payload, &sink()).await {
        eprintln!("[worktree setup] could not record a row for {session_id}: {e:#}");
    }
}

/// A session's setup as `carbon session setup` prints it: `state` is `none`
/// for a session with no setup, else what the status file says.
pub async fn report(session_id: &str) -> Result<serde_json::Value> {
    let dir = dir(session_id).await?;
    let state = match tokio::fs::read_to_string(status_path(&dir)).await {
        Ok(status) => status.trim().to_string(),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => "none".to_string(),
        Err(e) => return Err(e).context("could not read the setup status"),
    };
    let log = log_path(&dir, SetupStep::Setup);
    let tail = if state == "none" { Vec::new() } else { tail(&log).await };
    Ok(serde_json::json!({
        "state": state,
        "logPath": (state != "none").then(|| log.to_string_lossy().into_owned()),
        "tail": tail,
    }))
}

/// Answers once a session's setup is no longer running, or at `timeout`,
/// which leaves it running. For an agent about to install or test.
pub async fn wait(session_id: &str, timeout: Duration) -> Result<serde_json::Value> {
    let deadline = tokio::time::Instant::now() + timeout.min(Duration::from_secs(600));
    loop {
        let report = report(session_id).await?;
        if report["state"] != "running" || tokio::time::Instant::now() >= deadline {
            return Ok(report);
        }
        tokio::time::sleep(Duration::from_secs(1)).await;
    }
}

/// Runs copy and setup again in a session's worktree, for the row's Run again
/// and `carbon session setup --rerun`.
pub async fn rerun(session_id: &str) -> Result<()> {
    let item = crate::store::get_session_index_item(session_id)
        .await?
        .with_context(|| format!("no session {session_id}"))?;
    if item.worktree_name.is_none() || item.worktree_removed {
        bail!("This session has no worktree to set up.");
    }
    if is_running(session_id) {
        bail!("Setup is already running in this session.");
    }
    if config(&item.project_path).await?.is_none_or(|c| !c.has_setup()) {
        bail!("{PROJECT_FILE} in {} has no worktree setup.", item.project_path);
    }
    let prepared = prepare(session_id, &item.project_path)
        .await
        .context("could not record the setup's status")?;
    if !start(prepared, item.cwd) {
        bail!("Setup is already running in this session.");
    }
    reopen(session_id).await;
    Ok(())
}

/// Stops a setup still running when its session settles or is deleted, and
/// closes its row. Nothing is left for the agent to wait on.
pub async fn stop(session_id: &str) {
    let Some((_, task)) = running().remove(session_id) else { return };
    task.abort();
    let Ok(dir) = dir(session_id).await else { return };
    close_interrupted(session_id, &dir, "Stopped when the session settled.").await;
}

/// Marks a setup that never finished as failed, with a row saying why.
async fn close_interrupted(session_id: &str, dir: &Path, why: &str) {
    let _ = write_status(dir, "failed").await;
    let log = log_path(dir, SetupStep::Setup);
    append(&log, &format!("\n{why}\n")).await;
    let Ok(bytes) = tokio::fs::read(run_path(dir)).await else { return };
    let _ = tokio::fs::remove_file(run_path(dir)).await;
    let Ok(run) = serde_json::from_slice::<Run>(&bytes) else { return };
    note(
        session_id,
        AgentEventPayload::WorktreeSetup {
            run_id: run.run_id,
            step: SetupStep::Setup,
            state: SetupState::Failed,
            command: run.command,
            copied: Vec::new(),
            tail: tail(&log).await,
            log_path: Some(log.to_string_lossy().into_owned()),
            exit_code: None,
            error: Some(why.to_string()),
        },
    )
    .await;
}

/// At startup: a setup a restart cut short says so, rather than leaving the
/// agent waiting on `running` for good.
pub async fn recover() {
    let Ok(home) = crate::store::get_home_app_dir().await else { return };
    let Ok(mut entries) = tokio::fs::read_dir(home.join("worktree-setup")).await else { return };
    while let Ok(Some(entry)) = entries.next_entry().await {
        let dir = entry.path();
        let status = tokio::fs::read_to_string(status_path(&dir)).await.unwrap_or_default();
        if status.trim() != "running" {
            continue;
        }
        let session_id = entry.file_name().to_string_lossy().into_owned();
        close_interrupted(&session_id, &dir, "Carbon restarted before setup finished.").await;
    }
}

/// Per session: the lock that runs cleanup once, and a count of reopens, so a
/// cleanup still running when its session is brought back does not mark the
/// next settle's cleanup done.
#[derive(Default)]
struct CleanupState {
    lock: tokio::sync::Mutex<()>,
    reopened: AtomicU64,
}

fn cleanup_state(session_id: &str) -> Arc<CleanupState> {
    static STATES: OnceLock<Mutex<HashMap<String, Arc<CleanupState>>>> = OnceLock::new();
    let mut states = STATES.get_or_init(Default::default).lock().unwrap_or_else(|e| e.into_inner());
    states.entry(session_id.to_string()).or_default().clone()
}

/// Holds [`CLEANUPS`] up for as long as one runs.
struct CleanupRunning;

impl CleanupRunning {
    fn new() -> Self {
        CLEANUPS.fetch_add(1, SeqCst);
        Self
    }
}

impl Drop for CleanupRunning {
    fn drop(&mut self) {
        CLEANUPS.fetch_sub(1, SeqCst);
    }
}

/// Runs the repo's cleanup in a session's worktree, once per settle. A settle
/// starts it in the background and a removal awaits it, so whichever comes
/// first runs it and the other finds it done. `announce` files a row; a
/// session about to be deleted has no log left to file one in.
pub async fn cleanup(item: &SessionIndexItem, announce: bool) {
    if item.worktree_name.is_none() || item.worktree_removed {
        return;
    }
    let _counted = CleanupRunning::new();
    let state = cleanup_state(&item.session_id);
    let _held = state.lock.lock().await;
    let reopened = state.reopened.load(SeqCst);
    let Ok(dir) = dir(&item.session_id).await else { return };
    if cleaned_path(&dir).exists() {
        return;
    }
    let config = match config(&item.project_path).await {
        Ok(Some(config)) => config,
        Ok(None) => return,
        Err(e) => {
            eprintln!("[worktree cleanup] {}: {e:#}", item.session_id);
            return;
        }
    };
    let Some(command) = config.cleanup() else { return };
    let tree = PathBuf::from(&item.cwd);
    if !tree.exists() {
        return;
    }
    let _ = tokio::fs::create_dir_all(&dir).await;
    let log = log_path(&dir, SetupStep::Cleanup);
    let _ = tokio::fs::write(&log, b"").await;
    let run_id = uuid::Uuid::now_v7().to_string();
    let row = |state, tail, exit_code, error| AgentEventPayload::WorktreeSetup {
        run_id: run_id.clone(),
        step: SetupStep::Cleanup,
        state,
        command: Some(command.to_string()),
        copied: Vec::new(),
        tail,
        log_path: Some(log.to_string_lossy().into_owned()),
        exit_code,
        error,
    };
    if announce {
        note(&item.session_id, row(SetupState::Running, Vec::new(), None, None)).await;
    }
    let env = command_env(&item.project_path, &tree, &item.session_id);
    let result = exec(command, &tree, &env, &log, CLEANUP_DEADLINE).await;
    if state.reopened.load(SeqCst) == reopened {
        let _ = tokio::fs::write(cleaned_path(&dir), b"").await;
    }
    if announce {
        let state = match result {
            Ok(Some(0)) => SetupState::Done,
            _ => SetupState::Failed,
        };
        let (exit_code, error) = match result {
            Ok(code) => (code, None),
            Err(error) => (None, Some(error)),
        };
        note(&item.session_id, row(state, tail(&log).await, exit_code, error)).await;
    }
}

/// A session brought back from settled may be settled again, and cleanup runs
/// again then.
pub async fn reopen(session_id: &str) {
    cleanup_state(session_id).reopened.fetch_add(1, SeqCst);
    if let Ok(dir) = dir(session_id).await {
        let _ = tokio::fs::remove_file(cleaned_path(&dir)).await;
    }
}

/// Removes a deleted session's status and logs.
pub async fn forget(session_id: &str) {
    if let Ok(dir) = dir(session_id).await {
        let _ = tokio::fs::remove_dir_all(dir).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_worktree_section_and_ignores_the_rest() {
        let file: ProjectFile = serde_json::from_str(
            r#"{"worktree":{"copy":[".env"],"setup":"pnpm i","cleanup":"","later":1},"other":true}"#,
        )
        .unwrap();
        let config = file.worktree.unwrap();
        assert_eq!(config.copy, vec![".env"]);
        assert_eq!(config.setup(), Some("pnpm i"));
        assert_eq!(config.cleanup(), None);
        assert!(config.has_setup());
        assert!(!WorktreeConfig::default().has_setup());
    }

    #[test]
    fn a_copy_path_cannot_leave_the_repo() {
        assert_eq!(inside_repo("./apps/web/.env").unwrap(), PathBuf::from("apps/web/.env"));
        assert!(inside_repo("../secrets").is_err());
        assert!(inside_repo("/etc/passwd").is_err());
        assert!(inside_repo("a/../../b").is_err());
        assert!(inside_repo(" ").is_err());
    }

    #[test]
    fn the_tail_keeps_the_last_frame_and_drops_colour() {
        let log = "one\n\x1b[32mtwo\x1b[0m\nprogress 10%\rprogress 100%\r\n\n";
        assert_eq!(tail_lines(log), vec!["one", "two", "progress 100%"]);
        let many: String = (0..30).map(|i| format!("line {i}\n")).collect();
        let tail = tail_lines(&many);
        assert_eq!(tail.len(), TAIL_LINES);
        assert_eq!(tail.last().unwrap(), "line 29");
    }

    #[tokio::test]
    async fn copies_what_is_missing_and_never_overwrites() {
        let base = std::env::temp_dir().join(format!("carbon-setup-copy-{}", uuid::Uuid::now_v7()));
        let (root, tree) = (base.join("root"), base.join("tree"));
        std::fs::create_dir_all(root.join("apps/web")).unwrap();
        std::fs::create_dir_all(root.join("config/nested")).unwrap();
        std::fs::create_dir_all(&tree).unwrap();
        std::fs::write(root.join(".env"), "A=1").unwrap();
        std::fs::write(root.join("apps/web/.env.local"), "B=2").unwrap();
        std::fs::write(root.join("config/nested/x"), "x").unwrap();
        std::fs::write(tree.join(".env"), "mine").unwrap();
        let log = base.join("log");
        let paths = [".env", "apps/web/.env.local", "config", "missing"].map(String::from);
        let copied = copy_files(&root, &tree, &paths, &log).await.unwrap();
        assert_eq!(copied, vec!["apps/web/.env.local", "config"]);
        assert_eq!(std::fs::read_to_string(tree.join(".env")).unwrap(), "mine");
        assert_eq!(std::fs::read_to_string(tree.join("apps/web/.env.local")).unwrap(), "B=2");
        assert_eq!(std::fs::read_to_string(tree.join("config/nested/x")).unwrap(), "x");
        let written = std::fs::read_to_string(&log).unwrap();
        assert!(written.contains("Kept .env") && written.contains("Skipped missing"), "{written}");
        std::fs::remove_dir_all(base).ok();
    }

    #[tokio::test]
    #[cfg(unix)]
    async fn never_copies_the_worktrees_or_writes_through_a_symlink() {
        let base = std::env::temp_dir().join(format!("carbon-setup-loop-{}", uuid::Uuid::now_v7()));
        let root = base.join("root");
        let tree = root.join(".claude/worktrees/me");
        std::fs::create_dir_all(root.join(".claude/worktrees/sibling")).unwrap();
        std::fs::create_dir_all(&tree).unwrap();
        std::fs::create_dir_all(root.join("apps")).unwrap();
        std::fs::create_dir_all(base.join("elsewhere")).unwrap();
        std::fs::write(root.join(".claude/settings.json"), "{}").unwrap();
        std::fs::write(root.join(".claude/worktrees/sibling/big"), "x").unwrap();
        std::fs::write(root.join("apps/.env"), "A=1").unwrap();
        std::os::unix::fs::symlink(base.join("elsewhere"), tree.join("apps")).unwrap();
        let log = base.join("log");
        let paths = [".claude", "apps/.env"].map(String::from);
        let copied = copy_files(&root, &tree, &paths, &log).await.unwrap();
        assert_eq!(copied, vec![".claude"]);
        assert!(tree.join(".claude/settings.json").exists());
        assert!(!tree.join(".claude/worktrees").exists());
        assert!(!base.join("elsewhere/.env").exists());
        assert!(std::fs::read_to_string(&log).unwrap().contains("through a symlink"));
        std::fs::remove_dir_all(base).ok();
    }

    #[tokio::test]
    #[cfg(unix)]
    async fn runs_in_the_tree_with_its_variables_and_reports_the_exit() {
        let base = std::env::temp_dir().join(format!("carbon-setup-exec-{}", uuid::Uuid::now_v7()));
        std::fs::create_dir_all(&base).unwrap();
        let log = base.join("log");
        let env = command_env("/the/root", &base, "s1");
        let code = exec("echo \"$CARBON_PROJECT_ROOT $CARBON_SESSION_ID $(pwd -P)\"; exit 3", &base, &env, &log, Duration::from_secs(20))
            .await
            .unwrap();
        assert_eq!(code, Some(3));
        let out = std::fs::read_to_string(&log).unwrap();
        let real = std::fs::canonicalize(&base).unwrap();
        assert!(out.contains(&format!("/the/root s1 {}", real.display())), "{out}");

        let late = exec("sleep 30", &base, &env, &log, Duration::from_millis(300)).await.unwrap_err();
        assert!(late.contains("stopped"), "{late}");
        std::fs::remove_dir_all(base).ok();
    }
}
