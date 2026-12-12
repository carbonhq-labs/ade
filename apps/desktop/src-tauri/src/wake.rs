//! Waking a stopped machine before a session starts on it (#417). A Boat
//! sandbox stops itself when idle, and its server answers nothing until
//! something resumes it; the reader stores that something as the machine's
//! wake command (`boat resume bx_…`).
//!
//! The command runs on this Mac through the reader's login shell, so a
//! provider CLI on their `PATH` works and signs in with its own login. Its
//! stdout is thrown away and its stderr is read only to explain a failure:
//! nothing it prints is stored or logged.
//!
//! One wake per machine at a time. Callers in one process share the running
//! one; the Mac's app and its server, which both start sessions, queue on a
//! lock file, and the second takes the first's outcome from a record beside
//! it rather than running the command again.

use futures_util::future::{BoxFuture, FutureExt, Shared};
use std::{
    collections::{HashMap, HashSet},
    future::Future,
    path::{Path, PathBuf},
    process::Stdio,
    sync::{Arc, LazyLock, Mutex},
    time::Duration,
};
use tokio::time::Instant;

/// The whole wake, command and wait for the server together.
pub const BUDGET: Duration = Duration::from_secs(180);

/// How often a waking machine is asked whether it answers yet.
const POLL: Duration = if cfg!(test) { Duration::from_millis(20) } else { Duration::from_secs(2) };

/// How much of a failed command's stderr the reader is shown.
const STDERR_LINES: usize = 5;

/// How much of it is kept while it is read, a progress bar being megabytes.
const STDERR_BYTES: usize = 64 * 1024;

/// How long a failed command's stderr is read for after it exits.
const STDERR_GRACE: Duration = Duration::from_millis(250);

type Wake = Shared<BoxFuture<'static, Result<(), String>>>;

/// Wakes in flight in this process, by machine id, with when each gives up.
static WAKES: LazyLock<Mutex<HashMap<String, (Wake, Instant)>>> = LazyLock::new(Default::default);

/// This process's own wakes, and why each machine's last one failed, kept
/// until it connects or the next wake starts so the row says it rather than
/// a bare "could not reach". `rev` counts every change, which is how the app
/// tells a newer report of them from an older one.
static OWN: LazyLock<Mutex<Own>> = LazyLock::new(Default::default);

#[derive(Default)]
struct Own {
    waking: HashSet<String>,
    failed: HashMap<String, Failure>,
    rev: u64,
}

/// Why a wake failed, with what tells that wake from another: the command it
/// ran and when it ended. The app and the Mac's server each hold failures,
/// so a clear in one cannot reach the other's copy; the app drops a copy
/// that ended before its own clear, and the row shows one only while its
/// command is still the machine's.
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct Failure {
    pub error: String,
    pub command: String,
    pub at: u64,
}

/// When this process first stamped a report: a restarted server's reports
/// outrank every one the server before it sent.
static BOOT: LazyLock<u64> = LazyLock::new(|| now_ms() as u64);

/// Orders reports of one server's wakes: its boot, then its `rev`.
pub type Stamp = (u64, u64);

/// What the Mac's server says it is waking and why its wakes failed, so the
/// app draws them too.
static MIRROR: LazyLock<Mutex<Mirror>> = LazyLock::new(Default::default);

/// Reports land through separately spawned tasks, a snapshot on connect and
/// an event per change, so any can land after a newer one. Each is applied
/// only where its stamp is newer than what is held, and none while no
/// connection could confirm it.
#[derive(Default)]
struct Mirror {
    live: bool,
    /// Disconnected since the last snapshot. The server may have changed
    /// nothing meanwhile, so the next snapshot's stamp can equal `floor`.
    resync: bool,
    /// The newest snapshot applied.
    floor: Stamp,
    /// The newest event applied per machine, where newer than `floor`.
    seen: HashMap<String, Stamp>,
    waking: HashSet<String>,
    failed: HashMap<String, Failure>,
    /// When this app last cleared each machine's failure.
    cleared: HashMap<String, u64>,
}

#[cfg_attr(not(feature = "desktop"), allow(dead_code))]
impl Mirror {
    fn event(&mut self, id: &str, waking: bool, failure: Option<Failure>, stamp: Stamp) -> bool {
        let newer = self.live && stamp > self.floor && self.seen.get(id).is_none_or(|seen| stamp > *seen);
        if newer {
            self.seen.insert(id.to_string(), stamp);
            self.set(id, waking, failure);
        }
        newer
    }

    fn snapshot(&mut self, state: &serde_json::Value) -> bool {
        let Some(stamp) = state["boot"].as_u64().zip(state["rev"].as_u64()) else {
            return false;
        };
        let newer = stamp > self.floor || (self.resync && stamp == self.floor);
        if !self.live || !newer {
            return false;
        }
        self.resync = false;
        // A machine whose event is newer than the snapshot keeps that event.
        let newer: Vec<(String, bool, Option<Failure>)> = self
            .seen
            .iter()
            .filter(|(_, seen)| **seen > stamp)
            .map(|(id, _)| (id.clone(), self.waking.contains(id), self.failed.get(id).cloned()))
            .collect();
        let ids = state["waking"].as_array().into_iter().flatten().filter_map(|v| v.as_str());
        self.waking = ids.map(str::to_string).collect();
        let failed: HashMap<String, Failure> = serde_json::from_value(state["failed"].clone()).unwrap_or_default();
        self.failed = failed.into_iter().filter(|(id, failure)| self.stands(id, failure)).collect();
        for (id, waking, failure) in newer {
            self.set(&id, waking, failure);
        }
        self.floor = stamp;
        self.seen.retain(|_, seen| *seen > stamp);
        true
    }

    fn set(&mut self, id: &str, waking: bool, failure: Option<Failure>) {
        match waking {
            true => self.waking.insert(id.to_string()),
            false => self.waking.remove(id),
        };
        match failure.filter(|failure| self.stands(id, failure)) {
            Some(failure) => self.failed.insert(id.to_string(), failure),
            None => self.failed.remove(id),
        };
    }

    /// Whether `failure` ended after this app last cleared `id`'s.
    fn stands(&self, id: &str, failure: &Failure) -> bool {
        self.cleared.get(id).is_none_or(|cleared| failure.at > *cleared)
    }

    fn clear(&mut self, id: &str, at: u64) {
        self.cleared.insert(id.to_string(), at);
        self.failed.remove(id);
    }

    /// Stamps stay, so a report from before the drop stays refused after it;
    /// a snapshot at the newest of them is the server unchanged since.
    fn disconnected(&mut self) {
        let newest = self.seen.drain().map(|(_, seen)| seen).max();
        self.floor = self.floor.max(newest.unwrap_or_default());
        self.resync = true;
        self.live = false;
        self.waking.clear();
        self.failed.clear();
    }
}

fn lock<T>(m: &'static Mutex<T>) -> std::sync::MutexGuard<'static, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// The stored command, where one is worth running.
pub fn command(wake: Option<&str>) -> Option<String> {
    wake.map(str::trim).filter(|c| !c.is_empty()).map(str::to_string)
}

/// Whether machine `id` is being woken, here or by the Mac's server.
pub fn is_waking(id: &str) -> bool {
    let own = lock(&OWN).waking.contains(id);
    own || lock(&MIRROR).waking.contains(id)
}

/// Why the last wake of `id` failed, while that still stands and was a run
/// of `wake`, the machine's command now.
pub fn failure(id: &str, wake: Option<&str>) -> Option<String> {
    let wake = command(wake);
    let current = |failure: &&Failure| Some(&failure.command) == wake.as_ref();
    let own = lock(&OWN).failed.get(id).filter(current).map(|f| f.error.clone());
    own.or_else(|| lock(&MIRROR).failed.get(id).filter(current).map(|f| f.error.clone()))
}

/// `id` answered, or its command changed: an old failure says nothing now.
pub fn clear_failure(id: &str) {
    {
        let mut own = lock(&OWN);
        if own.failed.remove(id).is_some() {
            own.rev += 1;
        }
    }
    lock(&MIRROR).clear(id, now_ms() as u64);
}

/// The Mac's server reported starting or finishing a wake of `id`, with why
/// it failed, as of `stamp`.
#[cfg(feature = "desktop")]
pub fn mirror(id: &str, waking: bool, failure: Option<Failure>, stamp: Stamp) {
    let applied = lock(&MIRROR).event(id, waking, failure, stamp);
    if applied {
        crate::servers::announce();
    }
}

/// This process's own wakes and failures, with the stamp they stand at, which
/// the serve command `wake_state` answers the app with when it connects.
pub fn snapshot() -> serde_json::Value {
    let own = lock(&OWN);
    let waking: Vec<&String> = own.waking.iter().collect();
    serde_json::json!({ "waking": waking, "failed": own.failed, "boot": *BOOT, "rev": own.rev })
}

/// The app's connection to the Mac's server is up: its reports count again.
#[cfg(feature = "desktop")]
pub fn connected() {
    lock(&MIRROR).live = true;
}

/// The app's connection to the Mac's server dropped. Its marks go, since one
/// nobody can confirm would read as waking forever, and so does any report
/// still landing from that connection.
#[cfg(feature = "desktop")]
pub fn disconnected() {
    lock(&MIRROR).disconnected();
}

/// Takes `state`, a [`snapshot`] read on connect, where it is newer than what
/// the app holds; answers whether it was.
#[cfg(feature = "desktop")]
pub fn reconcile(state: &serde_json::Value) -> bool {
    lock(&MIRROR).snapshot(state)
}

/// Records whether this process is waking `id` and why its wake failed, and
/// tells whoever draws it: the app, from the Mac's server, or this app's rows.
fn report(id: &str, waking: bool, failure: Option<Failure>) {
    let rev = {
        let mut own = lock(&OWN);
        match waking {
            true => own.waking.insert(id.to_string()),
            false => own.waking.remove(id),
        };
        match &failure {
            Some(failure) => own.failed.insert(id.to_string(), failure.clone()),
            None => own.failed.remove(id),
        };
        own.rev += 1;
        own.rev
    };
    #[cfg(feature = "desktop")]
    {
        if crate::is_server() {
            // An older app answers "does not answer", which costs nothing.
            let args = serde_json::json!({ "id": id, "waking": waking, "failure": failure, "boot": *BOOT, "rev": rev });
            tokio::spawn(async move { crate::serve::host_call("server_waking", args).await });
        } else {
            crate::servers::announce();
        }
    }
    #[cfg(not(feature = "desktop"))]
    let _ = rev;
}

/// What asking a machine whether it is up answered.
#[derive(Debug, Clone, PartialEq)]
pub enum Answer {
    Up,
    /// Nothing answered: the box is stopped, or its tunnel has nothing behind it.
    Down,
    /// It answered and said no, such as a stale token or a refused key. Waking
    /// fixes none of that, and running the command anyway would turn the
    /// reader's cure into a three-minute timeout.
    Refused(String),
}

/// Before a session starts on machine `id`, all by `deadline`: up answers at
/// once, a refusal fails with its own words, and down runs the wake `command`
/// and waits for it to answer. A call while one runs for `id` shares it, in
/// this process and across the Mac's app and server. Callers pass `now +`
/// [`BUDGET`], less whatever they already spent of it.
pub async fn wake<F, Fut>(id: &str, name: &str, command: &str, deadline: Instant, answers: F) -> Result<(), String>
where
    F: Fn() -> Fut + Send + Sync + 'static,
    Fut: Future<Output = Answer> + Send + 'static,
{
    let shared = crate::store::config_dir().await.ok();
    wake_in(id, name, command, deadline, shared, answers).await
}

/// [`wake`], with its lock and record kept in `shared`.
pub(crate) async fn wake_in<F, Fut>(id: &str, name: &str, command: &str, deadline: Instant, shared: Option<PathBuf>, answers: F) -> Result<(), String>
where
    F: Fn() -> Fut + Send + Sync + 'static,
    Fut: Future<Output = Answer> + Send + 'static,
{
    let (wake, ends) = {
        let mut wakes = lock(&WAKES);
        match wakes.get(id) {
            Some(running) => running.clone(),
            None => {
                // Registered, and its start taken, before the machine is
                // asked anything: another process's wake that ends while
                // that first answer is awaited is this one's answer too.
                let started = now_ms();
                // Spawned, so a caller giving up never stops it halfway with
                // the machine marked waking and the command killed.
                let job = tokio::spawn(run(id.to_string(), name.to_string(), command.to_string(), deadline, started, shared, answers));
                let wake = async move { job.await.unwrap_or_else(|e| Err(format!("the wake stopped: {e}"))) }.boxed().shared();
                wakes.insert(id.to_string(), (wake.clone(), deadline));
                (wake, deadline)
            }
        }
    };
    if deadline >= ends {
        // The wake's own deadline ends it, with words saying why.
        return wake.await;
    }
    tokio::time::timeout_at(deadline, wake).await.unwrap_or_else(|_| Err(format!("{name} was still waking when this start ran out of time.")))
}

/// What is left of the time to `deadline`, in whole seconds, for messages.
fn seconds_to(deadline: Instant) -> u64 {
    deadline.saturating_duration_since(Instant::now()).as_secs_f64().ceil() as u64
}

async fn run<F, Fut>(id: String, name: String, command: String, deadline: Instant, started: u128, shared: Option<PathBuf>, answers: F) -> Result<(), String>
where
    F: Fn() -> Fut + Send + Sync + 'static,
    Fut: Future<Output = Answer> + Send + 'static,
{
    let seconds = seconds_to(deadline);
    let outcome = match tokio::time::timeout_at(deadline, answers()).await {
        Err(_) => Err(format!("{name} did not answer within {seconds} s.")),
        Ok(Answer::Up) => {
            clear_failure(&id);
            Ok(())
        }
        Ok(Answer::Refused(why)) => Err(why),
        Ok(Answer::Down) => {
            report(&id, true, None);
            let outcome = attempt(&id, &name, &command, seconds, deadline, started, shared, &answers).await;
            let failure = outcome.as_ref().err().map(|error| Failure { error: error.clone(), command: command.clone(), at: now_ms() as u64 });
            report(&id, false, failure);
            outcome
        }
    };
    lock(&WAKES).remove(&id);
    outcome
}

/// One wake of a machine found down, under `shared`'s lock where given.
/// Another process's wake that ended after this one `started` is this one's
/// answer too, failure included, so a machine is never woken twice for one
/// start.
#[allow(clippy::too_many_arguments)]
async fn attempt<F, Fut>(
    id: &str,
    name: &str,
    command: &str,
    seconds: u64,
    deadline: Instant,
    started: u128,
    shared: Option<PathBuf>,
    answers: &F,
) -> Result<(), String>
where
    F: Fn() -> Fut + Sync,
    Fut: Future<Output = Answer>,
{
    let late = || format!("{name} did not answer within {seconds} s of running its wake command `{command}`.");
    let (_held, record) = match &shared {
        Some(dir) => {
            let held = tokio::time::timeout_at(deadline, hold(dir.join(format!("wake-{id}.lock")))).await.map_err(|_| late())?;
            (held, Some(dir.join(format!("wake-{id}.result"))))
        }
        None => (None, None),
    };
    let since = record.as_deref().and_then(|path| ended_since(path, started));
    match since {
        Some(Err(error)) => return Err(error),
        // Woken by the other process; what is left is the wait.
        Some(Ok(())) => {}
        None => {
            if _held.is_some() {
                // Inside the budget: the lock may have taken most of it.
                match tokio::time::timeout_at(deadline, answers()).await.map_err(|_| late())? {
                    Answer::Up => return Ok(()),
                    Answer::Refused(why) => return Err(why),
                    Answer::Down => {}
                }
            }
            let ran = match exec(command, deadline).await {
                Err(Ran::Late) => Err(format!("The wake command for {name}, `{command}`, was still running after {seconds} s.")),
                Err(Ran::Failed(why)) => Err(format!("The wake command for {name}, `{command}`, {why}")),
                Ok(()) => Ok(()),
            };
            if let (Some(path), Err(error)) = (&record, &ran) {
                write_record(path, Some(error));
            }
            ran?;
        }
    }
    let wait = async {
        loop {
            match answers().await {
                Answer::Up => return Ok(()),
                Answer::Refused(why) => return Err(why),
                Answer::Down => tokio::time::sleep(POLL).await,
            }
        }
    };
    let outcome = tokio::time::timeout_at(deadline, wait).await.unwrap_or_else(|_| Err(late()));
    // Only a wake that ran its command speaks for the processes behind it.
    if let (Some(path), None) = (&record, since) {
        write_record(path, outcome.as_ref().err());
    }
    outcome
}

fn now_ms() -> u128 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or_default()
}

/// The outcome another process wrote at `path`, where it ended at or after `started`.
fn ended_since(path: &Path, started: u128) -> Option<Result<(), String>> {
    let record: serde_json::Value = serde_json::from_slice(&std::fs::read(path).ok()?).ok()?;
    let at = record["at"].as_u64()? as u128;
    (at >= started).then(|| match record["error"].as_str() {
        Some(error) => Err(error.to_string()),
        None => Ok(()),
    })
}

fn write_record(path: &Path, error: Option<&String>) {
    let body = serde_json::json!({ "at": now_ms() as u64, "error": error });
    if let Err(e) = std::fs::write(path, body.to_string()) {
        eprintln!("[wake] could not record the outcome: {e}");
    }
}

/// An exclusive `flock` on `path`, held until the file drops. `None` where it
/// cannot be had, which costs a second run of the command, not a refusal.
async fn hold(path: PathBuf) -> Option<std::fs::File> {
    tokio::task::spawn_blocking(move || {
        #[cfg(windows)]
        return crate::store::lock_file(&path).ok();
        #[cfg(unix)]
        {
            let file = std::fs::OpenOptions::new().create(true).truncate(false).write(true).open(path).ok()?;
            let locked = file.lock().is_ok();
            locked.then_some(file)
        }
    })
    .await
    .ok()
    .flatten()
}

/// Why the command did not succeed.
enum Ran {
    Failed(String),
    /// Still running at the deadline, and stopped.
    Late,
}

/// `$SHELL -lc command` in a process group of its own, answering why it
/// failed. `-l` so a `PATH` exported from `.zprofile`, where installers write
/// it, is there. Past `deadline` the whole group is killed, so a child the
/// command started cannot run on into a retry; one left behind by a command
/// that finished is the command's business, such as a server it started.
async fn exec(command: &str, deadline: Instant) -> Result<(), Ran> {
    let shell = crate::binpath::login_shell();
    #[cfg(unix)]
    let mut process = crate::binpath::command(&shell);
    #[cfg(unix)]
    process.args(["-l", "-c", command]);
    #[cfg(windows)]
    let mut process = crate::local_servers::powershell(&format!("& {{ {command} }}; if (-not $?) {{ exit 1 }}; if ($null -ne $LASTEXITCODE) {{ exit $LASTEXITCODE }}"));
    process
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    let (mut child, group) = crate::local_servers::ProcessTree::spawn(&mut process)
        .map_err(|e| Ran::Failed(format!("could not start: {shell}: {e}")))?;
    // Read apart from the exit: a helper the command left in the background
    // inherits the pipe and holds it open long after the shell is done.
    let stderr = Arc::new(Mutex::new(Vec::new()));
    let mut reader = child.stderr.take().map(|pipe| tokio::spawn(drain(pipe, stderr.clone())));
    let status = match tokio::time::timeout_at(deadline, child.wait()).await {
        Err(_) => return Err(Ran::Late),
        Ok(status) => status.map_err(|e| Ran::Failed(format!("could not be waited on: {e}")))?,
    };
    group.disarm().map_err(|e| Ran::Failed(format!("could not release the command process tree: {e}")))?;
    if status.success() {
        // The reader is left draining, since closing the pipe under a
        // helper still writing to it would kill the helper with SIGPIPE.
        return Ok(());
    }
    if let Some(reader) = reader.as_mut() {
        // The command's own lines were written before it exited; a helper
        // holding the pipe gets a moment, not the deadline.
        let _ = tokio::time::timeout(STDERR_GRACE, reader).await;
    }
    let code = match status.code() {
        Some(code) => format!("exited with code {code}"),
        None => "was killed by a signal".to_string(),
    };
    let stderr = String::from_utf8_lossy(&lock_arc(&stderr)).into_owned();
    match tail(&stderr) {
        tail if tail.is_empty() => Err(Ran::Failed(format!("{code}."))),
        tail => Err(Ran::Failed(format!("{code}:\n{tail}"))),
    }
}

/// Reads `pipe` to its end, keeping its last [`STDERR_BYTES`] in `into`.
async fn drain(mut pipe: tokio::process::ChildStderr, into: Arc<Mutex<Vec<u8>>>) {
    use tokio::io::AsyncReadExt;
    let mut chunk = [0u8; 8192];
    while let Ok(n @ 1..) = pipe.read(&mut chunk).await {
        let mut kept = lock_arc(&into);
        kept.extend_from_slice(&chunk[..n]);
        let over = kept.len().saturating_sub(STDERR_BYTES);
        kept.drain(..over);
    }
}

fn lock_arc<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// The last lines of `stderr`, each cut short, since a progress bar can be
/// one line of megabytes.
fn tail(stderr: &str) -> String {
    let lines: Vec<&str> = stderr.lines().map(str::trim_end).filter(|l| !l.trim().is_empty()).collect();
    let start = lines.len().saturating_sub(STDERR_LINES);
    lines[start..]
        .iter()
        .map(|line| match line.char_indices().nth(300) {
            Some((at, _)) => format!("  {}…", &line[..at]),
            None => format!("  {line}"),
        })
        .collect::<Vec<_>>()
        .join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    };

    fn within(budget: Duration) -> Instant {
        Instant::now() + budget
    }

    fn scratch(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("carbon-wake-{name}-{}", uuid::Uuid::now_v7()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// Answers once it has been asked `after` times.
    fn answers_after(after: usize) -> (Arc<AtomicUsize>, impl Fn() -> BoxFuture<'static, Answer> + Send + Sync + 'static) {
        let asked = Arc::new(AtomicUsize::new(0));
        let count = asked.clone();
        (asked, move || {
            let n = count.fetch_add(1, Ordering::SeqCst) + 1;
            async move { if n > after { Answer::Up } else { Answer::Down } }.boxed()
        })
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn a_native_windows_wake_reports_failure_and_honors_the_deadline() {
        let deadline = Instant::now() + Duration::from_secs(10);
        assert!(matches!(exec("[Console]::Error.WriteLine('wake failed'); exit 3", deadline).await,
            Err(Ran::Failed(message)) if message.contains("code 3") && message.contains("wake failed")));
        assert!(matches!(exec("Start-Sleep -Seconds 60", Instant::now() + Duration::from_millis(500)).await, Err(Ran::Late)));
    }

    #[test]
    fn a_blank_command_is_none() {
        assert_eq!(command(None), None);
        assert_eq!(command(Some("  ")), None);
        assert_eq!(command(Some(" boat resume bx ")).as_deref(), Some("boat resume bx"));
    }

    #[tokio::test]
    #[cfg(unix)]
    async fn runs_the_command_then_waits_for_the_server() {
        let dir = scratch("ok");
        let ran = dir.join("ran");
        let (asked, answers) = answers_after(3);
        let command = format!("echo woke >> '{}'", ran.display());
        let woke = wake_in("ok", "boat", &command, within(Duration::from_secs(10)), None, answers).await;
        assert_eq!(woke, Ok(()));
        assert_eq!(std::fs::read_to_string(&ran).unwrap(), "woke\n");
        assert_eq!(asked.load(Ordering::SeqCst), 4);
        assert!(!is_waking("ok"), "the mark goes with the wake");
        assert_eq!(failure("ok", Some(&command)), None);
        std::fs::remove_dir_all(dir).ok();
    }

    #[tokio::test]
    #[cfg(unix)]
    async fn concurrent_starts_share_one_wake() {
        let dir = scratch("shared");
        let ran = dir.join("ran");
        let command = format!("echo woke >> '{}'; sleep 0.3", ran.display());
        let (_, answers) = answers_after(2);
        let first = wake_in("shared", "boat", &command, within(Duration::from_secs(10)), None, answers);
        let joiners = (0..4).map(|_| {
            let command = command.clone();
            async move {
                // Started once the first is already running.
                tokio::time::sleep(Duration::from_millis(50)).await;
                assert!(is_waking("shared"));
                wake_in("shared", "boat", &command, within(Duration::from_secs(10)), None, || async {
                    if true {
                        panic!("only the first wake asks");
                    }
                    Answer::Down
                }).await
            }
        });
        let (first, rest) = tokio::join!(first, futures_util::future::join_all(joiners));
        assert_eq!(first, Ok(()));
        assert!(rest.iter().all(|r| r.is_ok()), "{rest:?}");
        assert_eq!(std::fs::read_to_string(&ran).unwrap(), "woke\n", "ran once");
        std::fs::remove_dir_all(dir).ok();
    }

    #[tokio::test]
    #[cfg(unix)]
    async fn a_failing_command_says_its_code_and_stderr() {
        let (asked, answers) = answers_after(1);
        // Stdout spelled so the command's own text does not contain it.
        let command = "printf 'sec%s' ret; for i in 1 2 3 4 5 6 7; do echo line $i >&2; done; exit 3";
        let error = wake_in("fails", "boat", command, within(Duration::from_secs(10)), None, answers).await.unwrap_err();
        assert!(error.contains("exited with code 3"), "{error}");
        assert!(error.contains("boat") && error.contains(command), "{error}");
        assert!(error.contains("line 7") && error.contains("line 3") && !error.contains("line 2"), "the last five lines: {error}");
        assert!(!error.contains("secret"), "stdout is never shown: {error}");
        assert_eq!(failure("fails", Some(command)), Some(error), "kept for the row");
        assert_eq!(asked.load(Ordering::SeqCst), 1, "a failed wake does not wait");
        assert!(!is_waking("fails"));
    }

    #[tokio::test]
    #[cfg(unix)]
    async fn a_server_that_never_answers_times_out() {
        let (_, answers) = answers_after(usize::MAX);
        let error = wake_in("late", "boat", "true", within(Duration::from_millis(300)), None, answers).await.unwrap_err();
        assert!(error.contains("boat did not answer within") && error.contains("`true`"), "{error}");
        assert!(!is_waking("late"));
        assert_eq!(failure("late", Some("true")), Some(error.clone()));
        // The next start begins clean, and a connect clears it too.
        let (_, answers) = answers_after(1);
        wake_in("late", "boat", "true", within(Duration::from_secs(5)), None, answers).await.unwrap();
        assert_eq!(failure("late", Some("true")), None);
        lock(&OWN).failed.insert("late".into(), Failure { error: "old".into(), command: "true".into(), at: 1 });
        clear_failure("late");
        assert_eq!(failure("late", Some("true")), None);
        // Over, so the next start runs it again rather than sharing a failure.
        assert!(!lock(&WAKES).contains_key("late"));
    }

    #[tokio::test]
    #[cfg(unix)]
    async fn a_command_still_running_at_the_deadline_is_stopped() {
        let (_, answers) = answers_after(usize::MAX);
        let error = wake_in("hung", "boat", "sleep 30", within(Duration::from_millis(300)), None, answers).await.unwrap_err();
        assert!(error.contains("still running"), "{error}");
    }

    /// The shell's children go with it, or a retry overlaps the first wake.
    #[tokio::test]
    #[cfg(unix)]
    async fn the_deadline_stops_what_the_command_started() {
        let dir = scratch("group");
        let pid_file = dir.join("pid");
        let command = format!("sleep 60 & echo $! > '{}'; wait", pid_file.display());
        let (_, answers) = answers_after(usize::MAX);
        let error = wake_in("group", "boat", &command, within(Duration::from_millis(1500)), None, answers).await.unwrap_err();
        assert!(error.contains("still running"), "{error}");
        let pid: libc::pid_t = std::fs::read_to_string(&pid_file).unwrap().trim().parse().unwrap();
        let mut gone = false;
        for _ in 0..100 {
            // SAFETY: signal 0 only asks whether the process exists.
            if unsafe { libc::kill(pid, 0) } != 0 {
                gone = true;
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert!(gone, "the command's own child {pid} was killed");
        std::fs::remove_dir_all(dir).ok();
    }

    /// A finished command keeps what it started in the background: a wake
    /// command may well start the server itself.
    #[tokio::test]
    #[cfg(unix)]
    async fn a_finished_command_keeps_its_background_children() {
        let dir = scratch("kept");
        let pid_file = dir.join("pid");
        let command = format!("nohup sleep 5 > /dev/null 2>&1 & echo $! > '{}'", pid_file.display());
        let (_, answers) = answers_after(1);
        wake_in("kept", "boat", &command, within(Duration::from_secs(10)), None, answers).await.unwrap();
        let pid: libc::pid_t = std::fs::read_to_string(&pid_file).unwrap().trim().parse().unwrap();
        // SAFETY: signal 0 asks; SIGKILL tidies the sleep this test started.
        assert_eq!(unsafe { libc::kill(pid, 0) }, 0, "still running");
        unsafe { libc::kill(pid, libc::SIGKILL) };
        std::fs::remove_dir_all(dir).ok();
    }

    /// A helper the command leaves in the background holds stderr open:
    /// success starts polling at once and the helper keeps running, and a
    /// failure still says its own lines without waiting for the helper.
    #[tokio::test]
    #[cfg(unix)]
    async fn a_helper_holding_stderr_does_not_hold_the_wake() {
        let dir = scratch("helper");
        let pid_file = dir.join("pid");
        let command = format!("sleep 5 & echo $! > '{}'; exit 0", pid_file.display());
        let (asked, answers) = answers_after(1);
        let started = Instant::now();
        wake_in("helper", "boat", &command, within(Duration::from_secs(3)), None, answers).await.unwrap();
        assert!(started.elapsed() < Duration::from_secs(2), "{:?}", started.elapsed());
        assert_eq!(asked.load(Ordering::SeqCst), 2, "polling began");
        let pid: libc::pid_t = std::fs::read_to_string(&pid_file).unwrap().trim().parse().unwrap();
        // SAFETY: signal 0 asks; SIGKILL tidies the sleep this test started.
        assert_eq!(unsafe { libc::kill(pid, 0) }, 0, "the helper survived");
        unsafe { libc::kill(pid, libc::SIGKILL) };

        let command = format!("sleep 5 & echo $! > '{}'; echo not signed in >&2; exit 2", pid_file.display());
        let (_, answers) = answers_after(1);
        let started = Instant::now();
        let error = wake_in("helper-fails", "boat", &command, within(Duration::from_secs(3)), None, answers).await.unwrap_err();
        assert!(error.contains("exited with code 2") && error.contains("not signed in"), "{error}");
        assert!(started.elapsed() < Duration::from_secs(2), "{:?}", started.elapsed());
        let pid: libc::pid_t = std::fs::read_to_string(&pid_file).unwrap().trim().parse().unwrap();
        unsafe { libc::kill(pid, libc::SIGKILL) };
        std::fs::remove_dir_all(dir).ok();
    }

    /// A lock taken at the very end leaves no budget for the probe.
    #[tokio::test]
    async fn the_probe_after_the_lock_keeps_to_the_budget() {
        let dir = scratch("budget");
        let held = hold(dir.join("wake-budget.lock")).await.unwrap();
        // Down at once, so the wake goes on to the lock; slow after it.
        let asked = Arc::new(AtomicUsize::new(0));
        let slow = move || {
            let n = asked.fetch_add(1, Ordering::SeqCst);
            async move {
                if n > 0 {
                    tokio::time::sleep(Duration::from_secs(30)).await;
                }
                Answer::Down
            }
        };
        let release = tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(250)).await;
            drop(held);
        });
        let started = Instant::now();
        let error = wake_in("budget", "boat", "true", within(Duration::from_millis(400)), Some(dir.clone()), slow).await.unwrap_err();
        assert!(error.contains("did not answer within"), "{error}");
        assert!(started.elapsed() < Duration::from_secs(2), "{:?}", started.elapsed());
        release.await.unwrap();
        std::fs::remove_dir_all(dir).ok();
    }

    /// The app's connection drops while the server stays up and changes
    /// nothing: the reconnect's snapshot carries the same stamp as the last
    /// report, and is still the app's answer.
    #[test]
    fn a_reconnect_to_an_unchanged_server_takes_its_snapshot() {
        let state = serde_json::json!({ "waking": ["m"], "failed": { "f": failed("exit 4", 1) }, "boot": 1, "rev": 5 });
        let mut mirror = Mirror { live: true, ..Default::default() };
        assert!(mirror.snapshot(&state));
        mirror.disconnected();
        mirror.live = true;
        assert!(mirror.snapshot(&state), "the same stamp, once after a drop");
        assert!(mirror.waking.contains("m") && mirror.failed.contains_key("f"));
        assert!(!mirror.snapshot(&state), "but not twice");
        assert!(!mirror.event("m", false, None, (1, 5)), "events stay strictly newer");

        // The last report was an event: a snapshot at its stamp applies too.
        assert!(mirror.event("m", false, None, (1, 6)));
        mirror.disconnected();
        mirror.live = true;
        let state = serde_json::json!({ "waking": [], "failed": { "f": failed("exit 4", 1) }, "boot": 1, "rev": 6 });
        assert!(mirror.snapshot(&state));
        assert!(mirror.failed.contains_key("f") && !mirror.waking.contains("m"));
        assert!(!mirror.event("m", true, None, (1, 6)));
    }

    /// A snapshot read before the last event, landing after a drop, is stale:
    /// the drop folds the event's stamp into the floor, so the reconnect
    /// refuses it and waits for one that carries the event.
    #[test]
    fn a_reconnect_refuses_a_snapshot_older_than_the_last_event() {
        let mut mirror = Mirror { live: true, ..Default::default() };
        assert!(mirror.event("m", true, None, (1, 6)));
        assert!(mirror.event("f", false, Some(failed("exit 4", 1)), (1, 7)));
        mirror.disconnected();
        mirror.live = true;
        let stale = serde_json::json!({ "waking": ["f"], "failed": { "m": failed("exit 3", 1) }, "boot": 1, "rev": 5 });
        assert!(!mirror.snapshot(&stale), "a snapshot older than the last event");
        assert!(!mirror.waking.contains("f") && !mirror.failed.contains_key("m"));
        let unchanged = serde_json::json!({ "waking": ["m"], "failed": { "f": failed("exit 4", 1) }, "boot": 1, "rev": 7 });
        assert!(mirror.snapshot(&unchanged), "the server unchanged since the event");
        assert!(mirror.waking.contains("m"));
        assert_eq!(mirror.failed.get("f").map(|f| f.error.as_str()), Some("exit 4"));
    }

    fn failed(error: &str, at: u64) -> Failure {
        Failure { error: error.into(), command: "boat resume bx".into(), at }
    }

    /// The app cleared a failure the Mac's server still holds, on a connect
    /// or a new command: a reconnect's snapshot does not bring it back, and
    /// a failure ending after the clear still shows.
    #[test]
    fn a_cleared_failure_stays_cleared_across_a_reconnect() {
        let state = |rev: u64, failure: &Failure| {
            serde_json::json!({ "waking": [], "failed": { "m": failure }, "boot": 1, "rev": rev })
        };
        let old = failed("exit 4", 100);
        let mut mirror = Mirror { live: true, ..Default::default() };
        assert!(mirror.snapshot(&state(1, &old)));
        assert_eq!(mirror.failed.get("m"), Some(&old));
        mirror.clear("m", 200);
        mirror.disconnected();
        mirror.live = true;
        assert!(mirror.snapshot(&state(2, &old)));
        assert!(!mirror.failed.contains_key("m"), "the old failure stays cleared");
        assert!(mirror.event("m", false, Some(old.clone()), (1, 3)));
        assert!(!mirror.failed.contains_key("m"), "an event carrying it too");
        let new = failed("exit 5", 300);
        assert!(mirror.snapshot(&state(4, &new)));
        assert_eq!(mirror.failed.get("m"), Some(&new));
    }

    /// A failure speaks for the command that failed, whichever process holds
    /// it: once the machine's command is edited, its row says nothing of it.
    #[test]
    fn a_failure_speaks_only_for_its_own_command() {
        report("edited", false, Some(Failure { error: "exit 4".into(), command: "boat resume bx_1".into(), at: now_ms() as u64 }));
        assert_eq!(failure("edited", Some(" boat resume bx_1 ")).as_deref(), Some("exit 4"));
        assert_eq!(failure("edited", Some("boat resume bx_2")), None);
        assert_eq!(failure("edited", None), None);
        // The same failure held only by the server, as the app mirrors it.
        let held = lock(&OWN).failed.remove("edited").unwrap();
        lock(&MIRROR).failed.insert("edited".into(), held);
        assert_eq!(failure("edited", Some("boat resume bx_1")).as_deref(), Some("exit 4"), "held by the server");
        assert_eq!(failure("edited", Some("boat resume bx_2")), None);
        lock(&MIRROR).failed.remove("edited");
    }

    /// Reports land in any order: each is taken only where newer than what
    /// is held, and none from a connection that has dropped.
    #[test]
    fn reports_apply_newest_first_whatever_order_they_land_in() {
        let snap = |waking: &[&str], failed: serde_json::Value, boot: u64, rev: u64| {
            serde_json::json!({ "waking": waking, "failed": failed, "boot": boot, "rev": rev })
        };
        let mut mirror = Mirror::default();
        assert!(!mirror.event("m1", true, None, (1, 1)), "no connection yet");
        mirror.live = true;
        assert!(mirror.event("m1", true, None, (1, 5)));
        assert!(mirror.event("m1", false, Some(failed("exit 4", 6)), (1, 6)));
        // The snapshot read at rev 5, landing after the finish at 6: m2 is
        // taken from it, m1 keeps the newer finish.
        assert!(mirror.snapshot(&snap(&["m1", "m2"], serde_json::json!({}), 1, 5)));
        assert!(!mirror.waking.contains("m1") && mirror.waking.contains("m2"));
        assert_eq!(mirror.failed.get("m1").map(|f| f.error.as_str()), Some("exit 4"));
        // The start event, late.
        assert!(!mirror.event("m1", true, None, (1, 5)));
        assert!(!mirror.snapshot(&snap(&["m1"], serde_json::json!({}), 1, 4)), "an older snapshot");
        assert!(!mirror.waking.contains("m1"));

        // The server restarted: its snapshot outranks every report before it.
        assert!(mirror.snapshot(&snap(&[], serde_json::json!({}), 2, 1)));
        assert!(mirror.waking.is_empty() && mirror.failed.is_empty());
        assert!(!mirror.event("m2", true, None, (1, 9)), "from the server before");

        // Disconnected: marks go, and a report still landing is refused.
        assert!(mirror.event("m3", true, None, (2, 2)));
        mirror.disconnected();
        assert!(mirror.waking.is_empty());
        assert!(!mirror.event("m3", false, None, (2, 3)));
        assert!(!mirror.snapshot(&snap(&["m3"], serde_json::json!({}), 2, 3)));
        // Reconnected, the next snapshot puts it right; an older server's
        // answer carries no stamp and is not one.
        mirror.live = true;
        assert!(!mirror.snapshot(&serde_json::json!("unknown command")));
        assert!(mirror.snapshot(&snap(&["m3"], serde_json::json!({}), 2, 3)));
        assert!(mirror.waking.contains("m3"));
    }

    /// What the server reports is stamped from one counter, so the snapshot
    /// and the events after it order the same way in the app.
    #[test]
    fn a_snapshot_is_what_reconcile_reads() {
        report("snap", true, None);
        let state = snapshot();
        assert!(state["waking"].as_array().unwrap().iter().any(|v| v == "snap"));
        let at = (state["boot"].as_u64().unwrap(), state["rev"].as_u64().unwrap());
        let why = failed("exited with code 4", now_ms() as u64);
        report("snap", false, Some(why.clone()));
        let after = snapshot();
        assert_eq!(after["failed"]["snap"]["error"], "exited with code 4");
        let later = (after["boot"].as_u64().unwrap(), after["rev"].as_u64().unwrap());
        assert!(later > at);
        let mut mirror = Mirror { live: true, ..Default::default() };
        assert!(mirror.snapshot(&state) && mirror.waking.contains("snap"));
        assert!(mirror.event("snap", false, Some(why), later));
        assert!(!mirror.waking.contains("snap"));
        clear_failure("snap");
    }

    /// A stale token on a running server is not a stopped server.
    #[tokio::test]
    async fn a_refusal_never_runs_the_command() {
        let dir = scratch("refused");
        let ran = dir.join("ran");
        let command = format!("echo ran >> '{}'", ran.display());
        let refused = || async { Answer::Refused("boat: the server refused: wrong token".into()) };
        let error = wake_in("refused", "boat", &command, within(Duration::from_secs(10)), None, refused).await.unwrap_err();
        assert_eq!(error, "boat: the server refused: wrong token");
        assert!(!ran.exists(), "the command never ran");
        assert!(!is_waking("refused"));
        assert_eq!(failure("refused", Some(&command)), None, "no wake ran to fail");

        // Up front is the common case; one that turns to a refusal once woken
        // ends the wait at once rather than at the deadline.
        let asked = Arc::new(AtomicUsize::new(0));
        let count = asked.clone();
        let then_refused = move || {
            let n = count.fetch_add(1, Ordering::SeqCst);
            async move { if n == 0 { Answer::Down } else { Answer::Refused("boat: the server refused: wrong token".into()) } }
        };
        let started = Instant::now();
        let error = wake_in("refused-late", "boat", "true", within(Duration::from_secs(30)), None, then_refused).await.unwrap_err();
        assert!(error.contains("wrong token") && started.elapsed() < Duration::from_secs(5), "{error}");
        std::fs::remove_dir_all(dir).ok();
    }

    /// Nothing outlasts the deadline: not a slow first answer, and not a
    /// start joining a wake that has longer than it has.
    #[tokio::test]
    async fn a_short_budget_never_answers_late() {
        let slow_up = || async {
            tokio::time::sleep(Duration::from_millis(200)).await;
            Answer::Up
        };
        let started = Instant::now();
        let error = wake_in("short", "boat", "true", within(Duration::from_millis(30)), None, slow_up).await.unwrap_err();
        assert!(error.contains("did not answer within"), "{error}");
        assert!(started.elapsed() < Duration::from_millis(150), "{:?}", started.elapsed());

        let (_, answers) = answers_after(1);
        let long = wake_in("short-shared", "boat", "sleep 0.4", within(Duration::from_secs(10)), None, answers);
        let short = async {
            tokio::time::sleep(Duration::from_millis(50)).await;
            let joined = Instant::now();
            let error = wake_in("short-shared", "boat", "true", within(Duration::from_millis(30)), None, || async { Answer::Up }).await.unwrap_err();
            (error, joined.elapsed())
        };
        let (long, (error, waited)) = tokio::join!(long, short);
        assert_eq!(long, Ok(()), "the wake itself goes on");
        assert!(error.contains("ran out of time") && waited < Duration::from_millis(150), "{error} {waited:?}");
    }

    #[tokio::test]
    async fn up_runs_nothing() {
        let woke = wake_in("up", "boat", "exit 9", within(Duration::from_secs(5)), None, || async { Answer::Up }).await;
        assert_eq!(woke, Ok(()));
    }

    /// The other half of [`a_failed_wake_is_shared_across_processes`], run by
    /// it as a second process. Does nothing when run any other way.
    #[tokio::test]
    #[ignore]
    async fn wake_from_a_second_process() {
        let (Some(dir), Ok(command)) = (std::env::var_os("CARBON_WAKE_TEST_DIR"), std::env::var("CARBON_WAKE_TEST_COMMAND")) else {
            return;
        };
        let dir = PathBuf::from(dir);
        let id = std::env::var("CARBON_WAKE_TEST_ID").unwrap_or_default();
        std::fs::write(dir.join("ready"), "").unwrap();
        let outcome = wake_in(&id, "boat", &command, within(Duration::from_secs(30)), Some(dir.clone()), || async { Answer::Down }).await;
        std::fs::write(dir.join("child"), outcome.unwrap_err()).unwrap();
    }

    /// Starts [`wake_from_a_second_process`] waking `id` with `command`, and
    /// waits until it is about to.
    async fn second_process(dir: &Path, id: &str, command: &str) -> tokio::process::Child {
        let child = tokio::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "wake::tests::wake_from_a_second_process", "--ignored", "--test-threads=1"])
            .env("CARBON_WAKE_TEST_DIR", dir)
            .env("CARBON_WAKE_TEST_ID", id)
            .env("CARBON_WAKE_TEST_COMMAND", command)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()
            .unwrap();
        for _ in 0..500 {
            if dir.join("ready").exists() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        assert!(dir.join("ready").exists(), "the second process started");
        child
    }

    /// The app's first answer comes back only once the server's wake has
    /// failed: that failure was ended after the app's start, so it is the
    /// app's answer too, and the command never runs a second time.
    #[tokio::test]
    #[cfg(unix)]
    async fn a_wake_ending_during_the_first_answer_is_shared() {
        let dir = scratch("first");
        let ran = dir.join("ran");
        let command = format!("echo ran >> '{}'; sleep 0.5; echo not signed in >&2; exit 4", ran.display());
        let child = second_process(&dir, "first", &command).await;
        let record = dir.join("wake-first.result");
        let slow_down = move || {
            let record = record.clone();
            async move {
                while !record.exists() {
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
                // Well after the record, as a slow tunnel would answer.
                tokio::time::sleep(Duration::from_millis(50)).await;
                Answer::Down
            }
        };
        let here = wake_in("first", "boat", &command, within(Duration::from_secs(30)), Some(dir.clone()), slow_down).await.unwrap_err();
        assert!(child.wait_with_output().await.unwrap().status.success());
        let there = std::fs::read_to_string(dir.join("child")).unwrap();
        assert_eq!(std::fs::read_to_string(&ran).unwrap(), "ran\n", "the command ran once");
        assert_eq!(here, there, "one failure, both answers");
        std::fs::remove_dir_all(dir).ok();
    }

    /// The app and the Mac's server starting on one stopped machine at once:
    /// the command runs once, and its failure is both answers.
    #[tokio::test]
    #[cfg(unix)]
    async fn a_failed_wake_is_shared_across_processes() {
        let dir = scratch("two");
        let ran = dir.join("ran");
        let command = format!("echo ran >> '{}'; sleep 2; echo not signed in >&2; exit 4", ran.display());
        let child = second_process(&dir, "two", &command).await;
        let here = wake_in("two", "boat", &command, within(Duration::from_secs(30)), Some(dir.clone()), || async { Answer::Down }).await.unwrap_err();
        assert!(child.wait_with_output().await.unwrap().status.success());
        let there = std::fs::read_to_string(dir.join("child")).unwrap();
        assert_eq!(std::fs::read_to_string(&ran).unwrap(), "ran\n", "the command ran once");
        assert!(here.contains("exited with code 4") && here.contains("not signed in"), "{here}");
        assert_eq!(here, there, "one failure, both answers");

        // A start after that one ended is a new wake and runs it again.
        let _ = wake_in("two", "boat", &command, within(Duration::from_secs(30)), Some(dir.clone()), || async { Answer::Down }).await;
        assert_eq!(std::fs::read_to_string(&ran).unwrap(), "ran\nran\n");
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn keeps_the_last_lines_short() {
        let long = "x".repeat(1000);
        let tail = tail(&format!("a\n\nb\n{long}\n"));
        assert_eq!(tail.lines().count(), 3);
        assert!(tail.ends_with('…') && tail.len() < 400, "{tail}");
    }
}
