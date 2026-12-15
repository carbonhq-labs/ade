//! `carbon-serve`: the core over one WebSocket, with no Tauri in the process.
//! The wire mirrors Tauri's own `invoke` and `listen`, so the frontend reaches
//! either through one wrapper. See SERVE-PLAN.md.
//!
//! ```text
//! → {"v":1,"token":"…"}                         first frame, always
//! ← {"v":1}                                     or {"err":"…"} and close
//! → {"id":1,"cmd":"send_msg","args":{…}}        args exactly as `invoke` sends them
//! ← {"id":1,"ok":…}  or  {"id":1,"err":…}       err as a rejected `invoke` carries it
//! ← {"event":"agent_event","payload":{…}}       every event, to every client
//! ```
//!
//! A hello carrying `"deflate":true` gets every frame from [`DEFLATE_FLOOR`]
//! up as a binary frame of raw-deflated JSON — see [`frame_out`]. A server
//! that never heard of the field ignores it, so no version moves.
//!
//! The Mac app connects to its own server with `"host":{"browser":…}` in the
//! hello, which lets the server call back into it — see [`host_call`]:
//!
//! ```text
//! ← {"call":1,"cmd":"request","args":{…}}       the server asking the app
//! → {"reply":1,"ok":…}  or  {"reply":1,"err":"…"}
//! ```

use crate::{
    files, git,
    github::{self, MergeMethod},
    harness::Harness,
    issues::{self, IssuePriority, IssueQuery, IssueTracker},
    events::ApprovalPolicy,
    models::{Effort, ModelId},
    sink::Sink,
    store,
};
use anyhow::{Context, Result};
use flate2::{read::DeflateDecoder, write::DeflateEncoder, Compression};
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    net::SocketAddr,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, Weak},
};
use tokio::{
    net::{TcpListener, TcpStream},
    sync::{mpsc, watch, OwnedSemaphorePermit, Semaphore},
};
use tokio_tungstenite::tungstenite::{
    handshake::server::{ErrorResponse, Request, Response},
    http::StatusCode,
    Message,
};

/// The serve wire's version, checked in the first frame before anything else
/// is read. Bump it when a change would leave the other side doing the wrong
/// thing without saying so — the rule `carbon_proto::PROTOCOL_VERSION` follows.
/// The frontend states it again in `transport.ts`.
pub const PROTOCOL: u32 = 1;

/// Frames shorter than this go out as text even to a client that asked for
/// deflate: an event or a short reply saves too little to be worth the CPU.
const DEFLATE_FLOOR: usize = 16 * 1024;

/// One outgoing frame. A transcript page is 0.6–1.3MB of JSON and deflates
/// about 4.7×, which on a slow link is most of the wait — and tungstenite
/// has no permessage-deflate to do it for us.
pub fn frame_out(text: String, deflate: bool) -> Message {
    // Scoped here: `std::io::Read` at module level collides with tokio's
    // `AsyncReadExt::chain` in the upload path.
    use std::io::Write;
    if !deflate || text.len() < DEFLATE_FLOOR {
        return Message::text(text);
    }
    let mut encoder = DeflateEncoder::new(Vec::with_capacity(text.len() / 4), Compression::default());
    match encoder.write_all(text.as_bytes()).and_then(|()| encoder.finish()) {
        Ok(bytes) => Message::binary(bytes),
        Err(_) => Message::text(text),
    }
}

/// The most a binary frame may inflate to: tungstenite's own default cap on a
/// message, so a deflated frame can carry nothing a text one could not.
const INFLATED_CAP: u64 = 64 << 20;

/// The JSON text an incoming frame carries, inflating a binary one. `None`
/// for a binary frame that is not deflate or would inflate past
/// [`INFLATED_CAP`] — a few KB can expand to gigabytes, and the app reads
/// these from servers it does not control.
pub fn frame_in(message: Message) -> Option<String> {
    use std::io::Read;
    match message {
        Message::Text(text) => Some(text.to_string()),
        Message::Binary(bytes) => {
            let mut text = String::new();
            DeflateDecoder::new(&bytes[..])
                .take(INFLATED_CAP + 1)
                .read_to_string(&mut text)
                .ok()?;
            (text.len() as u64 <= INFLATED_CAP).then_some(text)
        }
        _ => None,
    }
}

const CLIENT_FRAMES: usize = 4096;
const CLIENT_BYTES: usize = 128 * 1024 * 1024;
const PREVIEW_BYTES: usize = 16 * 1024 * 1024;
const CLIENT_CALLS: usize = 32;

/// Allows a slow but useful link 32 KiB/s, plus time for scheduling and latency.
fn write_timeout(bytes: usize) -> std::time::Duration {
    std::time::Duration::from_secs(20 + bytes.div_ceil(32 * 1024) as u64)
}

struct RetainedFrame {
    text: Arc<str>,
    _bytes: OwnedSemaphorePermit,
    _item: OwnedSemaphorePermit,
}

/// Events and replies share a budget, held until the socket finishes writing.
struct ClientFrames {
    figma_credentials: bool,
    sender: mpsc::Sender<RetainedFrame>,
    bytes: Arc<Semaphore>,
    items: Arc<Semaphore>,
    closed: watch::Sender<bool>,
}

impl ClientFrames {
    fn new(figma_credentials: bool) -> (Arc<Self>, mpsc::Receiver<RetainedFrame>) {
        let (sender, receiver) = mpsc::channel(CLIENT_FRAMES);
        let (closed, _) = watch::channel(false);
        (Arc::new(Self {
            figma_credentials, sender, bytes: Arc::new(Semaphore::new(CLIENT_BYTES)),
            items: Arc::new(Semaphore::new(CLIENT_FRAMES)), closed,
        }), receiver)
    }

    fn close(&self) {
        self.closed.send_replace(true);
    }

    fn try_send(&self, text: Arc<str>) -> Option<()> {
        if *self.closed.borrow() { return None; }
        let bytes = u32::try_from(text.len()).ok()
            .and_then(|len| self.bytes.clone().try_acquire_many_owned(len).ok());
        let item = self.items.clone().try_acquire_owned().ok();
        if let (Some(bytes), Some(item)) = (bytes, item) {
            if self.sender.try_send(RetainedFrame { text, _bytes: bytes, _item: item }).is_ok() {
                return Some(());
            }
        }
        None
    }

    /// Overflow ends the connection; a committed event is recovered from its log.
    fn send(&self, text: Arc<str>) -> Option<()> {
        let sent = self.try_send(text);
        if sent.is_none() { self.close(); }
        sent
    }

    /// Preview loss is repaired by the committed event; preserve room for replies and state.
    fn preview(&self, text: Arc<str>) {
        if self.items.available_permits() > 128
            && self.bytes.available_permits() >= CLIENT_BYTES - PREVIEW_BYTES + text.len()
        {
            self.try_send(text);
        }
    }

    /// A reply that cannot fit fails its call explicitly instead of creating a reconnect loop.
    fn reply(&self, id: Value, reply: Value) {
        let text: Arc<str> = reply.to_string().into();
        if text.len() <= INFLATED_CAP as usize && self.try_send(text).is_some() { return; }
        self.send(json!({ "id": id, "err": "Reply exceeds the available stream budget. The command may have completed; inspect its state before retrying. Use transcript paging for large reads." }).to_string().into());
    }
}

/// How long a connection may take to prove itself — the `/file` head, or the
/// handshake plus hello — before it is dropped. Everything before the token is
/// checked is somebody unknown spending this process's memory.
const ADMIT: std::time::Duration = std::time::Duration::from_secs(10);

/// The most a `/file` request head may hold. Its URL carries a token and a
/// path; nothing a real client sends comes near this.
const FILE_HEAD_LIMIT: u64 = 16 * 1024;

/// Where a server writes the port it listens on for the app, then its
/// [`exe_stamp`], then its pid. The Mac's background server lets the OS pick
/// its port each start, so it never collides with a `carbon-serve` on 7317.
pub const PORT_FILE: &str = "serve-port";

/// Where launchd writes the Mac server's stdout and stderr.
pub const SERVER_LOG: &str = "server.log";

/// Runs the server until the process ends.
pub async fn run(port: u16) -> Result<()> {
    if let Ok(exe) = std::env::current_exe() {
        let _ = STARTED_FROM.set((exe.clone(), stamp_of(&exe)));
    }
    let sink = Sink::new(|event, payload| HUB.publish(event, &payload));
    let home = start_core(sink.clone()).await?;

    let (token, token_path) = mint_token().await?;
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let listener = TcpListener::bind(addr)
        .await
        .with_context(|| format!("could not bind {addr}"))?;
    write_port_file(&home, listener.local_addr()?.port()).await?;
    // Remote access fronts this listener rather than binding one of its own.
    crate::remote_access::fronts(listener.local_addr()?.port());
    if let Err(error) = crate::automations::start(&home, sink.clone()).await {
        eprintln!("[automations startup] {error:#}");
    }
    if let Err(error) = crate::board::start(&home, sink.clone()).await {
        eprintln!("[board startup] {error:#}");
    }
    if let Err(error) = crate::atoms::start(&home, sink.clone()).await {
        eprintln!("[atoms startup] {error:#}");
    }
    tokio::spawn(crate::remote_access::start(sink.clone()));
    tokio::spawn(crate::tunnel::warm(crate::tunnel::SHARE));

    eprintln!(
        "carbon-serve listening on ws://{}, token in {}",
        listener.local_addr()?,
        token_path.display()
    );

    listen(listener, HUB.clone(), sink, token.into(), home.join(carbon_proto::TUNNEL_URL_FILE).into(), false).await
}

/// The desktop background server runs the app’s own binary with
/// `--serve`. It is [`run`] on a port the OS picks, written to [`PORT_FILE`]
/// for the app, with Remote access served from the setting as the app used to.
/// See MAC-SERVER-PLAN.md.
#[cfg(feature = "desktop")]
pub async fn run_desktop() -> Result<()> {
    let sink = Sink::new(|event, payload| HUB.publish(event, &payload));
    let home = start_core(sink.clone()).await?;
    // launchd appends stdout and stderr here for the life of the login, so
    // past 10MB it starts over. The fd launchd opened is `O_APPEND`, so the
    // next line lands at the start of the emptied file.
    let log = home.join(SERVER_LOG);
    if std::fs::metadata(&log).is_ok_and(|m| m.len() > 10 << 20) {
        let _ = std::fs::OpenOptions::new().write(true).open(&log).and_then(|f| f.set_len(0));
    }

    let (token, _) = mint_token().await?;
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.context("could not bind a local port")?;
    let port = listener.local_addr()?.port();
    write_port_file(&home, port).await?;
    if let Err(error) = crate::automations::start(&home, sink.clone()).await {
        eprintln!("[automations startup] {error:#}");
    }
    if let Err(error) = crate::board::start(&home, sink.clone()).await {
        eprintln!("[board startup] {error:#}");
    }
    if let Err(error) = crate::atoms::start(&home, sink.clone()).await {
        eprintln!("[atoms startup] {error:#}");
    }
    tokio::spawn(crate::remote_access::start(sink.clone()));

    // launchd, and Quit and stop sessions in dev, stop the server with SIGTERM.
    #[cfg(unix)]
    tokio::spawn(async {
        use tokio::signal::unix::{signal, SignalKind};
        let (Ok(mut term), Ok(mut int)) = (signal(SignalKind::terminate()), signal(SignalKind::interrupt())) else {
            return;
        };
        tokio::select! {
            _ = term.recv() => {}
            _ = int.recv() => {}
        }
        shut_down(0).await;
    });

    eprintln!("carbon --serve listening on 127.0.0.1:{port}, home {}", home.display());
    listen(listener, HUB.clone(), sink, token.into(), home.join(carbon_proto::TUNNEL_URL_FILE).into(), true).await
}

/// Written by `carbon-serve` too, so a Carbon app installed later on a Mac
/// already serving finds this server rather than starting one of its own.
async fn write_port_file(home: &Path, port: u16) -> Result<()> {
    let stamp = exe_stamp().unwrap_or_default();
    let marker = if cfg!(all(target_os = "linux", feature = "desktop")) { "desktop\n" } else { "" };
    store::write_atomic(&home.join(PORT_FILE), format!("{port}\n{stamp}\n{}\n{marker}", std::process::id())).await
}

/// The executable's modified time, which moves when an update lands or cargo
/// rebuilds. The server writes the one it started from under its port; the
/// app compares it with the file now to tell a server running old code.
pub fn exe_stamp() -> Option<String> {
    #[cfg(all(feature = "desktop", target_os = "linux"))]
    return stamp_of(&crate::desktop_service::executable().ok()?);
    #[cfg(not(all(feature = "desktop", target_os = "linux")))]
    stamp_of(&std::env::current_exe().ok()?)
}

fn stamp_of(path: &Path) -> Option<String> {
    let modified = std::fs::metadata(path).ok()?.modified().ok()?;
    let since = modified.duration_since(std::time::UNIX_EPOCH).ok()?;
    Some(format!("{}.{:09}", since.as_secs(), since.subsec_nanos()))
}

/// `carbon-serve`'s binary and its stamp when it started. Taken at start, since
/// once an update renames over the file Linux's `current_exe` names the
/// deleted inode rather than the path.
static STARTED_FROM: std::sync::OnceLock<(PathBuf, Option<String>)> = std::sync::OnceLock::new();

/// Whether the binary on disk has moved since `carbon-serve` started: an update
/// landed and this process still runs the old code. False on the Mac's
/// server, which the app judges by the port file instead.
fn stale() -> bool {
    STARTED_FROM.get().is_some_and(|(path, then)| stamp_of(path) != *then)
}

/// How a restart exits. launchd's `KeepAlive` on a failed exit and systemd's
/// `Restart=on-failure` both bring back a non-zero exit alone, which is also
/// what keeps a stopped `carbon-serve` stopped. The Mac app's agent restarts on
/// any exit.
const RESTART_CODE: i32 = if cfg!(all(feature = "desktop", target_os = "macos")) { 0 } else { 75 };

/// Exits once no turn is running, for launchd or systemd to start the binary
/// now on disk. Asked by the app when the server it met is older than its
/// binary, and by an update. Twice is once.
async fn restart_when_idle() {
    static ASKED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    if ASKED.swap(true, std::sync::atomic::Ordering::Relaxed) {
        return;
    }
    tokio::spawn(async {
        while !crate::session::manager().close_if_idle().await {
            tokio::time::sleep(std::time::Duration::from_secs(2)).await;
        }
        eprintln!("[serve] restarting onto the binary now on disk");
        shut_down(RESTART_CODE).await;
    });
}

/// Runs `carbon update` from beside this binary, then restarts once idle where
/// it brought a new one. Answers `"restarting"`, or `"current"` where the
/// channel had nothing newer. The `carbon` there shipped in the same archive, so
/// it always knows `--channel`.
#[cfg(not(feature = "desktop"))]
async fn update_server(channel: String) -> Result<&'static str, String> {
    // One at a time: two apps on different channels would otherwise run two
    // installers over one binary, and the slower could land the older one.
    // Queued, the second runs the `carbon` the first installed, which reports
    // the newer version, and the installer keeps a newer install.
    static ONE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _one = ONE.lock().await;
    let carbon =STARTED_FROM.get().map(|(exe, _)| exe.with_file_name("carbon")).ok_or("could not find this server's binary")?;
    use tokio::io::AsyncReadExt;
    let mut child = tokio::process::Command::new(&carbon)
        .args(["update", "--channel", &channel])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| format!("could not run {}: {e}", carbon.display()))?;
    let mut stderr = child.stderr.take();
    let said = tokio::spawn(async move {
        let mut text = String::new();
        if let Some(stderr) = stderr.as_mut() {
            let _ = stderr.read_to_string(&mut text).await;
        }
        text
    });
    let status = match tokio::time::timeout(std::time::Duration::from_secs(300), child.wait()).await {
        Ok(status) => status.map_err(|e| format!("carbon update did not finish: {e}"))?,
        // The installer is `sh` running curl under `carbon`, so killing `carbon`
        // alone leaves a download that could still land a binary after this
        // answered — and nothing would restart onto it. Walked while `carbon`
        // is alive, or its children are reparented out of reach.
        Err(_) => {
            if let Some(root) = child.id() {
                crate::local_servers::kill_descendants(root).await;
            }
            let _ = child.kill().await;
            return Err("carbon update did not finish in 5 minutes".into());
        }
    };
    if !status.success() {
        let said = said.await.unwrap_or_default();
        return Err(said.lines().rfind(|l| !l.trim().is_empty()).unwrap_or("carbon update failed").trim().to_string());
    }
    if !stale() {
        return Ok("current");
    }
    restart_when_idle().await;
    Ok("restarting")
}

/// Restarts now, stopping every running turn. After a beat, so the reply
/// reaches the app first.
#[cfg(not(feature = "desktop"))]
fn restart_now() {
    tokio::spawn(async {
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
        eprintln!("[serve] restarting now, as asked");
        shut_down(RESTART_CODE).await;
    });
}

/// Ends the server and everything under it: the Remote access address file,
/// which would name a server that is gone, and every session's tree, which a
/// dev server or watcher would otherwise outlive.
///
/// Agents get 3s to exit the way a settle ends them, since pi and fx release
/// locks on a clean exit and a killed one stalls the next start. Then
/// whatever is left is killed off the process table, walked *before* the
/// agents went, so their reparented children are still named — and never off
/// the session map alone, whose locks a stuck send can hold forever.
pub(crate) async fn shut_down(code: i32) -> ! {
    crate::session::hold_sends();
    #[cfg(feature = "desktop")]
    crate::remote_access::stop_on_exit();
    let me = std::process::id();
    let walk = move || tokio::task::spawn_blocking(move || crate::local_servers::descendants(me));
    let mut tree = walk().await.unwrap_or_default();
    let _ = tokio::time::timeout(std::time::Duration::from_secs(3), crate::session::manager().stop_all()).await;
    // Again, for whatever a send already under way started meanwhile.
    tree.extend(walk().await.unwrap_or_default());
    // ponytail: a pid that exited in those 3s could be reused; a process
    // group per agent would make this one signal.
    for pid in tree.into_iter().filter(|&p| p != me) {
        #[cfg(unix)]
        unsafe { libc::kill(pid as libc::pid_t, libc::SIGKILL) };
        #[cfg(windows)]
        crate::local_servers::kill_pid(pid);
    }
    // `_exit`, not `process::exit`: once a phone's dictation has loaded a
    // model, ggml-metal's atexit handler aborts (lib.rs's `RunEvent::Exit`
    // says how), which would end every stop and restart as 134, not `code`.
    #[cfg(unix)]
    unsafe { libc::_exit(code) }
    #[cfg(windows)]
    std::process::exit(code)
}

/// Removes the browser profiles of deleted and settled sessions, the backlog
/// from before settle removed them itself. Temporary: drop it once releases
/// that settle without cleaning up are gone (#482).
///
/// An empty index sweeps nothing, since a missing file reads as no sessions
/// and would take every profile. The CEF root ignores `CARBON_HOME`, so a
/// server on a home of its own leaves it alone: that index is not the one
/// those profiles belong to.
async fn sweep_browser_profiles() {
    let Ok(index) = store::read_index().await else { return };
    if index.is_empty() {
        return;
    }
    let live: std::collections::HashSet<String> =
        index.into_iter().filter(|item| !item.archived).map(|item| item.session_id).collect();
    // Awaited, so nothing is served while the sweep judges against `live`: a
    // session made or unsettled meanwhile would lose a profile it just opened.
    // Only the renames are waited on; the removals run on.
    let _ = tokio::task::spawn_blocking(move || {
        #[cfg(all(feature = "cef", any(target_os = "macos", target_os = "linux", windows)))]
        if std::env::var_os("CARBON_HOME").is_none() {
            crate::cef::automation::sweep_profiles(&live);
        }
        crate::headless::automation::sweep_profiles(&live);
    })
    .await;
}

/// What every server does before it listens: refuse a home another Carbon
/// holds, reset what no child survived, and serve the orchestration socket.
async fn start_core(sink: Sink) -> Result<PathBuf> {
    crate::worktree_setup::install(sink.clone());
    crate::SERVER.store(true, std::sync::atomic::Ordering::Relaxed);
    // Two processes on one home reset each other's sessions at start, take
    // each other's socket and rewrite one index whole, each over the other.
    // A socket that answers is a Carbon already living here.
    let home = store::get_home_app_dir().await?;
    // Held for the life of the process. The socket check below alone lets
    // two servers starting at once both pass it, since neither has bound yet.
    let held = std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(home.join("serve.lock"))
        .context("could not open serve.lock")?;
    if held.try_lock().is_err() {
        anyhow::bail!("a Carbon server is already running on {}", home.display());
    }
    std::mem::forget(held);
    #[cfg(unix)]
    for name in [carbon_proto::SOCKET_NAME, carbon_proto::SOCKET_NAME_DEV] {
        let socket = home.join(name);
        if std::os::unix::net::UnixStream::connect(&socket).is_ok() {
            anyhow::bail!(
                "a Carbon is already running on {} ({} answers). Quit it, or start \
                 carbon-serve with CARBON_HOME set to a directory of its own.",
                home.display(),
                socket.display()
            );
        }
    }

    crate::secrets::clean_stale().await.map_err(anyhow::Error::msg)?;
    if let Err(error) = store::reset_in_progress_sessions().await { eprintln!("[session recovery err] {error:#}"); }
    crate::orchestration::recover_startup(&sink).await;
    if let Err(e) = store::backfill_removed_worktrees().await {
        eprintln!("[worktree backfill err] {e}");
    }
    if let Err(e) = store::backfill_session_tokens().await {
        eprintln!("[token backfill err] {e}");
    }
    sweep_browser_profiles().await;
    crate::auto_continue::rearm(&sink).await;
    crate::worktree_setup::recover().await;
    let page_sync_sink = sink.clone();
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(60)).await;
            if let Err(error) = crate::pages_sync::sync_linked_pages(page_sync_sink.clone()).await {
                eprintln!("[page sync err] {error}");
            }
        }
    });

    // Agents this server spawns reach it through `carbon`, so it serves the
    // socket the desktop app does — under `CARBON_HOME` where that is set.
    tokio::spawn(async move {
        if let Err(e) = crate::orchestration::serve(sink).await {
            eprintln!("[orchestration err] {e:#}");
        }
    });
    Ok(home)
}

/// What every client of this process hears: each event the core emits, and
/// [`Live`] beside it for a client that connects later. `carbon-serve` builds
/// its `Sink` on one; the desktop app's `Sink` publishes into [`HUB`] as well
/// as its webview, so the app can serve the same stream.
#[derive(Clone)]
pub struct Hub {
    clients: Arc<Mutex<Vec<Weak<ClientFrames>>>>,
    live: Arc<Mutex<Live>>,
}

impl Default for Hub {
    fn default() -> Self {
        Self { clients: Default::default(), live: Default::default() }
    }
}

impl Hub {
    /// The history row follows the same outstanding requests as the session.
    pub(crate) fn awaiting_input(&self, session: &str) -> bool {
        let asked = self.live.lock().unwrap_or_else(|e| e.into_inner()).asks.iter().any(|ask| ask["sessionId"] == session);
        asked || crate::secrets::awaiting_input(session)
    }

    /// Records state before publishing under the same lock a subscriber takes.
    pub fn publish(&self, event: &str, payload: &Value) {
        // Noted and sent under one lock, which is what lets a connecting
        // client take a snapshot and subscribe with nothing falling between
        // the two or landing in both.
        let mut live = self.live.lock().unwrap_or_else(|e| e.into_inner());
        live.note(event, payload);
        crate::automations::observe(event, payload);
        // No receivers is ordinary — nobody connected, or the app not
        // serving — and the frame would be built for nobody.
        let mut clients = self.clients.lock().unwrap_or_else(|e| e.into_inner());
        clients.retain(|client| client.strong_count() > 0);
        if clients.is_empty() { return; }
        let frame: Arc<str> = json!({ "event": event, "payload": payload }).to_string().into();
        let legacy_frame: Option<Arc<str>> = (event == "secret_requests_changed").then(|| {
            let mut payload = payload.clone();
            if let Some(rows) = payload["requests"].as_array_mut() {
                rows.retain(|r| r["target"]["kind"] != "figma_credential");
            }
            json!({ "event": event, "payload": payload }).to_string().into()
        });
        let preview = event == "agent_event" && payload["payload"]["type"] == "delta";
        clients.retain(|client| client.upgrade().is_some_and(|client| {
            let frame = if client.figma_credentials { &frame } else { legacy_frame.as_ref().unwrap_or(&frame) };
            if preview { client.preview(frame.clone()); !*client.closed.borrow() }
            else { client.send(frame.clone()).is_some() }
        }));
    }

    /// Snapshot and registration meet atomically with publication, including unlogged asks.
    fn subscribe(&self, figma_credentials: bool) -> (Arc<ClientFrames>, mpsc::Receiver<RetainedFrame>) {
        let live = self.live.lock().unwrap_or_else(|e| e.into_inner());
        let (client, outgoing) = ClientFrames::new(figma_credentials);
        client.send(live.snapshot(figma_credentials).into());
        self.clients.lock().unwrap_or_else(|e| e.into_inner()).push(Arc::downgrade(&client));
        (client, outgoing)
    }
}

/// Every server's hub, a static because Remote access serves it from a
/// second listener that comes and goes with the setting, and `live_state`
/// reads it from the command table.
pub static HUB: std::sync::LazyLock<Hub> = std::sync::LazyLock::new(Hub::default);

/// Serves `listener` until the future is dropped, which also drops every
/// connection it accepted — how the desktop app turns serving off.
/// `tunnel_file` holds the address whose origin is let through. `hosts` lets a
/// client offer itself as [`host_call`]'s answerer: the Mac server's own
/// listener alone, so a Mac reaching it through the tunnel is never handed
/// this Mac's browser.
pub async fn listen(
    listener: TcpListener,
    hub: Hub,
    sink: Sink,
    token: Arc<str>,
    tunnel_file: Arc<Path>,
    hosts: bool,
) -> Result<()> {
    let mut connections = tokio::task::JoinSet::new();
    loop {
        let (stream, peer) = tokio::select! {
            accepted = listener.accept() => match accepted {
                Ok(accepted) => accepted,
                Err(e) => {
                    eprintln!("[serve accept err] {e}");
                    continue;
                }
            },
            // Reaps finished connections, so the set holds live ones alone.
            Some(_) = connections.join_next() => continue,
        };
        let (sink, hub, token, tunnel_file) = (sink.clone(), hub.clone(), token.clone(), tunnel_file.clone());
        connections.spawn(async move {
            let served = match request_line(&stream).await {
                Some(line) if line.starts_with("GET /file?") => file(stream, &token).await,
                Some(line) if line.starts_with("POST /upload?") => upload(stream, &token).await,
                Some(line) if crate::board::http::is_route(&line) => {
                    crate::board::http::serve(stream, token.clone()).await;
                    Ok(())
                }
                Some(line) if crate::videos::studio::is_route(&line) => {
                    crate::videos::studio::serve_route(stream, token.clone()).await;
                    Ok(())
                }
                Some(_) => connection(stream, sink, hub, &token, &tunnel_file, hosts).await,
                None => Ok(()),
            };
            if let Err(e) = served {
                eprintln!("[serve conn {peer}] {e:#}");
            }
        });
    }
}

/// The server's token, written where only this account can read it.
///
/// Localhost is not a boundary the way `carbon.sock` is: the socket sits in a
/// `0700` directory, but a TCP port on `127.0.0.1` is open to every account on
/// the machine, and a VPS is often shared. The file is `0600` from its create.
pub async fn mint_token() -> Result<(String, PathBuf)> {
    let path = store::get_home_app_dir().await?.join("serve-token");
    let token = token_at(&path)?;
    Ok((token, path))
}

/// The token already in `path`, or a fresh one where it is missing or not one
/// this server wrote. Kept across starts: the server runs as a service that
/// restarts on reboot, update and crash, and a per-start token broke every
/// saved server each time. Deleting the file is how a reader rotates it.
/// Written back either way, so the file is `0600` whatever it was left at.
fn token_at(path: &Path) -> Result<String> {
    let kept = std::fs::read_to_string(path)
        .ok()
        .map(|t| t.trim().to_string())
        .filter(|t| t.len() == 64 && t.bytes().all(|b| b.is_ascii_hexdigit()));
    let token = kept.unwrap_or_else(|| {
        format!("{}{}", uuid::Uuid::new_v4().simple(), uuid::Uuid::new_v4().simple())
    });
    store::write_private_atomic(path, token.as_bytes())
        .with_context(|| format!("could not write {}", path.display()))?;
    Ok(token)
}

/// Whether a browser `Origin` names this machine. Any page can open a
/// WebSocket to localhost, so without this check a website the reader has
/// open could try tokens against the port. No `Origin` at all is a client
/// that is not a browser, which the token alone answers for.
fn local_origin(origin: &str) -> bool {
    let Some((scheme, rest)) = origin.split_once("://") else {
        return false;
    };
    if scheme != "http" && scheme != "https" {
        return false;
    }
    let host = if let Some(v6) = rest.strip_prefix('[') {
        v6.split(']').next().unwrap_or_default()
    } else {
        rest.split([':', '/']).next().unwrap_or_default()
    };
    matches!(host, "localhost" | "127.0.0.1" | "::1")
}

/// Whether `origin` is the Remote access address. A page there can only be
/// one this server answered, since the route forwards nowhere else, and a
/// phone's WebSocket names it as the origin it connected to. Read per
/// handshake, since Remote access comes and goes.
fn tunnel_origin(origin: &str, tunnel_file: &Path) -> bool {
    std::fs::read_to_string(tunnel_file).is_ok_and(|url| {
        let url = url.trim();
        !url.is_empty() && origin.trim_end_matches('/') == url.trim_end_matches('/')
    })
}

/// Equal-time compare, so the token cannot be read back a byte at a time off
/// how quickly a wrong one is refused.
pub(crate) fn same_token(given: &str, token: &str) -> bool {
    given.len() == token.len()
        && given
            .bytes()
            .zip(token.bytes())
            .fold(0u8, |acc, (a, b)| acc | (a ^ b))
            == 0
}

#[derive(Deserialize)]
struct Hello {
    v: u32,
    #[serde(default, rename = "figmaCredentials")]
    figma_credentials: bool,
    #[serde(default)]
    token: String,
    #[serde(default)]
    host: Option<HostOffer>,
    /// `"island"` from Carbon Island, which [`island_used`] counts by.
    #[serde(default)]
    client: Option<String>,
    /// The client reports the sessions it starts here itself — the reader's
    /// app on another machine — so this server must not count them too.
    #[serde(default)]
    counts: bool,
    /// The client inflates binary frames: see [`frame_out`].
    #[serde(default)]
    deflate: bool,
}

/// What the app can answer when it connects as the host.
#[derive(Deserialize)]
struct HostOffer {
    #[serde(default)]
    browser: bool,
}

/// The app connected to its own server, and the calls waiting on it. One at a
/// time: a second app on one home replaces the first.
struct Host {
    connection: u64,
    browser: bool,
    frames: Arc<ClientFrames>,
    waiting: HashMap<u64, tokio::sync::oneshot::Sender<Result<Value, Value>>>,
}

static HOST: Mutex<Option<Host>> = Mutex::new(None);
static NEXT_CALL: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);

fn host() -> std::sync::MutexGuard<'static, Option<Host>> {
    HOST.lock().unwrap_or_else(|e| e.into_inner())
}

/// Whether the connected app runs browser steps itself.
pub fn host_browser() -> bool {
    host().as_ref().is_some_and(|h| h.browser)
}

/// Asks the app connected as host. `None` where no app is connected; an app
/// that leaves mid-call answers an error, since the step may have half run.
pub async fn host_call(cmd: &str, args: Value) -> Option<Result<Value, Value>> {
    let answer = {
        let mut host = host();
        let host = host.as_mut()?;
        let call = NEXT_CALL.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let (tx, rx) = tokio::sync::oneshot::channel();
        host.frames.send(json!({ "call": call, "cmd": cmd, "args": args }).to_string().into())?;
        host.waiting.insert(call, tx);
        rx
    };
    Some(answer.await.unwrap_or_else(|_| Err(json!("The Carbon app closed before it answered."))))
}

/// The first frame's verdict: `None` admits the client. A version mismatch
/// names which side is behind, since the cure is opposite.
fn judge_hello(raw: &str, token: &str) -> Option<String> {
    let Ok(hello) = serde_json::from_str::<Hello>(raw) else {
        return Some(format!(
            "the first frame must be {{\"v\":{PROTOCOL},\"token\":\"…\"}}"
        ));
    };
    if hello.v != PROTOCOL {
        let cure = if hello.v < PROTOCOL {
            "update the Carbon app"
        } else {
            "update carbon-serve"
        };
        return Some(format!(
            "this client speaks serve protocol v{}, the server speaks v{PROTOCOL} — {cure}",
            hello.v
        ));
    }
    if !same_token(&hello.token, token) {
        return Some("wrong token".to_string());
    }
    None
}

#[derive(Deserialize)]
struct Call {
    id: Value,
    cmd: String,
    #[serde(default)]
    args: Value,
}

/// What lives in this process's memory and in no log, sent to every client as
/// it connects: open questions and permission requests, and each session's
/// background tasks. Status needs no copy here — every change is written to
/// the index, which a reconnecting client re-reads.
///
/// The retire rules are the frontend's own, so a client seeing this snapshot
/// draws what one connected the whole time would have: a decision answers its
/// request, and a turn that is over with no task left to ask strands the rest.
#[derive(Default)]
struct Live {
    asks: Vec<Value>,
    tasks: HashMap<String, Value>,
    running: std::collections::HashSet<String>,
    queued: HashMap<String, Value>,
}

impl Live {
    fn note(&mut self, event: &str, payload: &Value) {
        let session = payload["sessionId"].as_str().unwrap_or_default().to_string();
        match (event, payload["payload"]["type"].as_str()) {
            ("agent_event", Some("permission_requested" | "questions_asked")) => {
                self.asks.push(payload.clone());
            }
            ("agent_event", Some("permission_decided")) => {
                let id = &payload["payload"]["requestId"];
                self.asks
                    .retain(|a| !(a["sessionId"] == session.as_str() && &a["payload"]["requestId"] == id));
            }
            ("agent_event", Some("background_tasks_changed")) => {
                if payload["payload"]["tasks"].as_array().is_some_and(|t| t.is_empty()) {
                    self.tasks.remove(&session);
                    self.strand(&session);
                } else {
                    self.tasks.insert(session, payload.clone());
                }
            }
            ("queue_changed", _) => {
                if payload["queued"].as_array().is_some_and(|q| q.is_empty()) {
                    self.queued.remove(&session);
                } else {
                    self.queued.insert(session, payload.clone());
                }
            }
            ("session_status", _) => {
                if payload["status"] == "in_progress" {
                    self.running.insert(session);
                } else {
                    self.running.remove(&session);
                    self.strand(&session);
                }
            }
            _ => {}
        }
    }

    /// A follow-up can answer an async question after all work has finished.
    fn strand(&mut self, session: &str) {
        if !self.running.contains(session) && !self.tasks.contains_key(session) {
            self.asks.retain(|a| a["sessionId"] != session || a["payload"]["replyAsMessage"] == true);
        }
    }

    fn snapshot(&self, figma_credentials: bool) -> String {
        json!({ "event": "live_state", "payload": self.payload(figma_credentials) }).to_string()
    }

    fn payload(&self, figma_credentials: bool) -> Value {
        let tasks: Vec<&Value> = self.tasks.values().collect();
        let queued: Vec<&Value> = self.queued.values().collect();
        json!({ "asks": self.asks, "tasks": tasks, "queued": queued, "secrets": crate::secrets::snapshot(figma_credentials) })
    }
}

/// The request's first line, read without consuming it so the WebSocket
/// handshake still sees the whole request. `None` for a client that sent
/// nothing usable within a few seconds.
async fn request_line(stream: &TcpStream) -> Option<String> {
    let mut buf = [0u8; 2048];
    for _ in 0..300 {
        let n = stream.peek(&mut buf).await.ok()?;
        if n == 0 {
            return None;
        }
        if let Some(end) = buf[..n].windows(2).position(|w| w == b"\r\n") {
            return Some(String::from_utf8_lossy(&buf[..end]).into_owned());
        }
        if n == buf.len() {
            return None;
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    None
}

/// An HTTP request head: its target, the bearer token if one was sent, and
/// the body length it declared.
struct Head {
    range: Option<String>,
    target: String,
    bearer: Option<String>,
    length: Option<u64>,
}

/// Reads a request head off `stream`, bounded in size and time. The reader
/// comes back too, since it may already hold the start of a body.
async fn read_head(
    stream: TcpStream,
) -> Result<(Head, tokio::io::BufReader<tokio::io::Take<TcpStream>>)> {
    use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};

    let mut reader = BufReader::new(stream.take(FILE_HEAD_LIMIT));
    let mut line = String::new();
    let (mut bearer, mut length, mut range) = (None, None, None);
    // The rest of the head is read too, so closing does not reset the
    // connection under a response the client has not finished reading.
    let head = async {
        reader.read_line(&mut line).await?;
        loop {
            let mut header = String::new();
            if reader.read_line(&mut header).await? <= 2 {
                return Ok::<_, std::io::Error>(());
            }
            if let Some((name, value)) = header.split_once(':') {
                if name.eq_ignore_ascii_case("authorization") {
                    bearer = value.trim().strip_prefix("Bearer ").map(str::to_string);
                } else if name.eq_ignore_ascii_case("range") {
                    range = Some(value.trim().to_owned());
                } else if name.eq_ignore_ascii_case("content-length") {
                    length = value.trim().parse().ok();
                }
            }
        }
    };
    tokio::time::timeout(ADMIT, head).await.context("request head timed out")??;
    if reader.get_ref().limit() == 0 {
        anyhow::bail!("request head over {FILE_HEAD_LIMIT} bytes");
    }
    let target = line.split(' ').nth(1).unwrap_or_default().to_string();
    Ok((Head { target, bearer, length, range }, reader))
}

/// `POST /upload?name=…`: a file attached on another machine, written under
/// `attachments/uploads` so a send can name it. Answers the path it landed at.
/// Bearer token alone — nothing loads this from a URL.
async fn upload(stream: TcpStream, token: &str) -> Result<()> {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    let (head, reader) = read_head(stream).await?;
    // Whatever of the body arrived with the head sits in the reader's buffer.
    let early = reader.buffer().to_vec();
    let mut stream = reader.into_inner().into_inner();

    let query = head.target.split_once('?').map(|(_, q)| q).unwrap_or_default();
    let name = form_urlencoded::parse(query.as_bytes())
        .find(|(key, _)| *key == "name")
        .map(|(_, value)| value.into_owned())
        .unwrap_or_default();

    let refuse = |status: &str| format!("HTTP/1.1 {status}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
    if !same_token(head.bearer.as_deref().unwrap_or_default(), token) {
        stream.write_all(refuse("401 Unauthorized").as_bytes()).await?;
        return Ok(());
    }
    let Some(length) = head.length else {
        stream.write_all(refuse("411 Length Required").as_bytes()).await?;
        return Ok(());
    };
    if length > crate::attachments::MAX_UPLOAD_BYTES {
        stream.write_all(refuse("413 Content Too Large").as_bytes()).await?;
        return Ok(());
    }
    let Ok(path) = crate::attachments::upload_path(&name).await else {
        stream.write_all(refuse("400 Bad Request").as_bytes()).await?;
        return Ok(());
    };

    let mut out = tokio::fs::File::create(&path).await?;
    let mut body = (&early[..]).chain(&mut stream).take(length);
    // A dropped connection leaves no half a file behind to be named.
    let written = tokio::io::copy(&mut body, &mut out).await.unwrap_or(0);
    if written != length {
        let _ = tokio::fs::remove_file(&path).await;
        anyhow::bail!("upload ended at {written} of {length} bytes");
    }
    out.flush().await?;

    let path = path.to_string_lossy();
    let reply = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{path}",
        path.len()
    );
    stream.write_all(reply.as_bytes()).await?;
    stream.shutdown().await.ok();
    Ok(())
}

/// Streams a permitted file or a bounded byte range. Browser media requests can
/// seek without downloading the whole recording through the desktop webview.
async fn file(stream: TcpStream, token: &str) -> Result<()> {
    use tokio::io::AsyncWriteExt;

    let (head, reader) = read_head(stream).await?;
    let mut stream = reader.into_inner().into_inner();
    let query = head.target.split_once('?').map(|(_, q)| q).unwrap_or_default();
    // A header where the client can set one — the desktop app's proxy — so the
    // token rides no URL; the query for an `<img>` in a plain browser.
    let mut given = (head.bearer.unwrap_or_default(), String::new());
    for (key, value) in form_urlencoded::parse(query.as_bytes()) {
        match &*key {
            "token" if given.0.is_empty() => given.0 = value.into_owned(),
            "path" => given.1 = value.into_owned(),
            _ => {}
        }
    }

    let refuse = |status: &str| format!("HTTP/1.1 {status}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
    if !same_token(&given.0, token) {
        stream.write_all(refuse("401 Unauthorized").as_bytes()).await?;
        return Ok(());
    }
    let Some(path) = servable(&given.1).await else {
        stream.write_all(refuse("404 Not Found").as_bytes()).await?;
        return Ok(());
    };

    let mut body = tokio::fs::File::open(&path).await?;
    use tokio::io::{AsyncReadExt, AsyncSeekExt};
    let size = body.metadata().await?.len();
    let (status, range_header, len) = if let Some(range) = &head.range {
        let Some((start, len)) = file_range(range, size) else {
            let response = format!("HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */{size}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
            stream.write_all(response.as_bytes()).await?;
            return Ok(());
        };
        body.seek(std::io::SeekFrom::Start(start)).await?;
        let end = start + len - 1;
        ("206 Partial Content", format!("Content-Range: bytes {start}-{end}/{size}\r\n"), len)
    } else {
        ("200 OK", String::new(), size)
    };
    let head = format!(
        "HTTP/1.1 {status}\r\n{range_header}Accept-Ranges: bytes\r\nContent-Type: {}\r\nAccess-Control-Allow-Origin: *\r\nX-Content-Type-Options: nosniff\r\nContent-Length: {len}\r\nConnection: close\r\n\r\n",
        served_type(&path)
    );
    stream.write_all(head.as_bytes()).await?;
    tokio::io::copy(&mut body.take(len), &mut stream).await?;
    stream.shutdown().await.ok();
    Ok(())
}

/// WebKit asks for open-ended ranges through a custom scheme that buffers each reply.
fn file_range(header: &str, size: u64) -> Option<(u64, u64)> {
    let ranges = http_range::HttpRange::parse(header, size).ok()?;
    let range = ranges.first()?;
    (range.length > 0).then(|| (range.start, range.length.min(2 << 20)))
}

/// The canonical path where it sits inside a servable directory, else `None`
/// — absent and forbidden answer alike, so the route does not say which files
/// exist outside them.
async fn servable(path: &str) -> Option<PathBuf> {
    let home = store::get_home_app_dir().await.ok()?;
    let real = tokio::fs::canonicalize(path).await.ok()?;
    if let Some(real) = servable_under(&home, path).await {
        return Some(real);
    }
    let opened = OPENED_VIDEOS.lock().unwrap_or_else(|e| e.into_inner());
    opened.contains(&real).then_some(real)
}

/// Videos the Files view opened or the chat played, by canonical path — the desktop app's
/// `allow_file` stated again. A video is too big to answer inline, so the
/// viewer streams it through `/file`, and nothing else would let a project
/// file through. Never shrinks, as the asset scope does not.
static OPENED_VIDEOS: std::sync::LazyLock<Mutex<std::collections::HashSet<PathBuf>>> =
    std::sync::LazyLock::new(Default::default);

async fn read_file(path: &str) -> Result<files::FileBody, String> {
    let body = files::read_body(path).await?;
    if let files::FileBody::Video { path } = &body {
        OPENED_VIDEOS
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(PathBuf::from(path));
    }
    Ok(body)
}

async fn servable_under(home: &std::path::Path, path: &str) -> Option<PathBuf> {
    let real = tokio::fs::canonicalize(path).await.ok()?;
    let browser = home.join("browser");
    // The owner reads every Board file, and this route answers the server's own token alone.
    for root in [home.join("attachments"), browser.join("recordings"), browser.join("shots"), home.join("board/attachments")] {
        if let Ok(root) = tokio::fs::canonicalize(&root).await {
            if real.starts_with(&root) && real.is_file() {
                return Some(real);
            }
        }
    }
    if let Ok(videos) = tokio::fs::canonicalize(home.join("videos")).await {
        if real.is_file() && crate::videos::servable(&videos, &real) {
            return Some(real);
        }
    }
    None
}

/// A Board file is stored under its id with no extension, so its type is the one recorded
/// at upload — but only where it is one this route already serves, so an upload naming
/// itself `text/html` is still sent as bytes.
fn served_type(path: &std::path::Path) -> &'static str {
    let in_board = path.extension().is_none()
        && path.parent().is_some_and(|dir| dir.ends_with("board/attachments"));
    if !in_board {
        return content_type(path);
    }
    let recorded = std::fs::read(path.with_extension("json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok())
        .and_then(|meta| meta["type"].as_str().map(str::to_owned))
        .unwrap_or_default();
    const SERVED: &[&str] = &[
        "image/png", "image/jpeg", "image/gif", "image/webp", "video/mp4", "video/quicktime", "video/webm",
        "audio/wav", "audio/mpeg", "audio/mp4", "audio/ogg", "audio/flac", "audio/aac", "audio/opus", "application/pdf",
    ];
    SERVED.iter().find(|t| **t == recorded).copied().unwrap_or("application/octet-stream")
}

fn content_type(path: &std::path::Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("mp4" | "m4v") => "video/mp4",
        Some("mov") => "video/quicktime",
        Some("webm") => "video/webm",
        Some("wav") => "audio/wav",
        Some("mp3") => "audio/mpeg",
        Some("m4a") => "audio/mp4",
        Some("ogg") => "audio/ogg",
        Some("flac") => "audio/flac",
        Some("aac") => "audio/aac",
        Some("opus") => "audio/opus",
        Some("html" | "htm") => "text/plain; charset=utf-8",
        Some("pdf") => "application/pdf",
        Some("txt" | "md" | "markdown") => "text/plain; charset=utf-8",
        Some("csv") => "text/csv; charset=utf-8",
        _ => "application/octet-stream",
    }
}

async fn connection(
    stream: TcpStream,
    sink: Sink,
    hub: Hub,
    token: &str,
    tunnel_file: &Path,
    hosts: bool,
) -> Result<()> {
    let admitted = tokio::time::timeout(ADMIT, async {
        let ws = tokio_tungstenite::accept_hdr_async(stream, |req: &Request, resp: Response| {
            match req.headers().get("origin").map(|o| o.to_str().unwrap_or_default()) {
                Some(origin) if !local_origin(origin) && !tunnel_origin(origin, tunnel_file) => {
                    let mut refused = ErrorResponse::new(Some("origin not allowed".to_string()));
                    *refused.status_mut() = StatusCode::FORBIDDEN;
                    Err(refused)
                }
                _ => Ok(resp),
            }
        })
        .await
        .context("handshake")?;
        let (write, mut read) = ws.split();
        loop {
            match read.next().await {
                Some(Ok(Message::Text(text))) => return Ok(Some((write, read, text.to_string()))),
                Some(Ok(Message::Ping(_) | Message::Pong(_))) => continue,
                _ => return Ok::<_, anyhow::Error>(None),
            }
        }
    })
    .await
    .context("no hello in time")??;
    let Some((mut write, mut read, hello)) = admitted else {
        return Ok(());
    };
    if let Some(refusal) = judge_hello(&hello, token) {
        write
            .send(Message::text(json!({ "err": refusal }).to_string()))
            .await
            .ok();
        write.close().await.ok();
        return Ok(());
    }
    // Subscribed only once admitted, so nothing reaches a client the token
    // has not let in — and under the lock the sink notes events with, so the
    // snapshot and the stream meet exactly.
    let hello = serde_json::from_str::<Hello>(&hello).ok();
    let figma_credentials = hello.as_ref().is_some_and(|h| h.figma_credentials);
    let (replies, mut outgoing) = hub.subscribe(figma_credentials);
    // `release` is the CLI release this binary shipped in, which is what the
    // app compares with the newest one out. Set by release-cli.yml alone, so a
    // local build says none and is never offered an update. `dictation` is
    // whether `transcribe_upload` exists here, so a phone knows to draw a mic.
    let welcome = json!({
        "v": PROTOCOL,
        "version": env!("CARGO_PKG_VERSION"),
        "release": option_env!("CARBON_CLI_VERSION"),
        "stale": stale(),
        "dictation": cfg!(feature = "desktop"),
        // Read by the app to tag a session it starts here, as a closed value.
        "os": std::env::consts::OS,
    });
    // The welcome stays text whatever was asked: a client reads it before it
    // knows whether this server understood `deflate` at all.
    let deflate = hello.as_ref().is_some_and(|h| h.deflate);
    tokio::time::timeout(write_timeout(welcome.to_string().len()), write.send(Message::text(welcome.to_string()))).await??;

    // Replies come back from concurrent tasks, so one writer owns the socket.
    let writer_client = replies.clone();
    let mut writer_closed = replies.closed.subscribe();
    let writer = tokio::spawn(async move {
        loop {
            if *writer_closed.borrow() { break; }
            let frame = tokio::select! {
                biased;
                _ = writer_closed.changed() => break,
                reply = outgoing.recv() => match reply {
                    Some(reply) => reply,
                    None => break,
                },
            };
            let sent = tokio::select! {
                biased;
                _ = writer_closed.changed() => break,
                sent = tokio::time::timeout(write_timeout(frame.text.len()), write.send(frame_out(frame.text.to_string(), deflate))) => sent,
            };
            if !matches!(sent, Ok(Ok(()))) {
                break;
            }
        }
        writer_client.close();
        let _ = tokio::time::timeout(std::time::Duration::from_secs(1), write.close()).await;
    });

    let connection = NEXT_CALL.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    // Read before the filter: a remote reader's app reaches this server
    // through the tunnel or a `carbon-serve` listener too, neither of them hosts.
    let counts = hello.as_ref().is_some_and(|h| h.counts);
    let hello = hello.filter(|_| hosts);
    // The local listener alone, like the host offer: the island runs on this Mac.
    let island = hello.as_ref().is_some_and(|h| h.client.as_deref() == Some("island"));
    let offer = hello.and_then(|h| h.host);
    if let Some(offer) = offer {
        *host() = Some(Host { connection, browser: offer.browser, frames: replies.clone(), waiting: HashMap::new() });
        // This server writes the machine list itself while no app is
        // connected, so the copy the app read at launch may be stale (#760).
        tokio::spawn(host_call("reload_servers", Value::Null));
    }

    // Not `?`: a reset must still reach the cleanup below, or a call
    // waiting on this host waits forever.
    let mut failed = None;
    let mut closed = replies.closed.subscribe();
    // Only watch calls retain this handle, so disconnecting also drops an in-flight registration.
    let canvas_watch = Arc::new(std::sync::Mutex::new(None));
    let calls = Arc::new(Semaphore::new(CLIENT_CALLS));
    loop {
        if *closed.borrow() { break; }
        let frame = tokio::select! {
            biased;
            _ = closed.changed() => break,
            frame = read.next() => match frame { Some(frame) => frame, None => break },
        };
        let text = match frame {
            Ok(Message::Text(text)) => text,
            Ok(Message::Close(_)) => break,
            Ok(_) => continue,
            Err(e) => {
                failed = Some(e);
                break;
            }
        };
        let frame: Value = serde_json::from_str(&text).unwrap_or_default();
        if frame.get("reply").is_some() {
            answered(connection, frame);
            continue;
        }
        let call: Call = match serde_json::from_value(frame) {
            Ok(call) => call,
            Err(e) => {
                eprintln!("[serve] unreadable frame: {e}");
                continue;
            }
        };
        #[cfg(all(feature = "desktop", windows))]
        if hosts && call.cmd == "stop_for_update" {
            if !crate::session::manager().close_if_idle().await {
                replies.reply(call.id.clone(), json!({"id": call.id, "err": "Finish active turns and close terminals before updating Carbon."}));
                continue;
            }
            shut_down(0).await;
        }
        #[cfg(all(feature = "desktop", target_os = "linux"))]
        if hosts && call.cmd == "stop_desktop_server" {
            replies.reply(call.id.clone(), json!({ "id": call.id, "ok": null }));
            tokio::spawn(async {
                tokio::time::sleep(std::time::Duration::from_millis(300)).await;
                shut_down(0).await
            });
            continue;
        }
        let permit = tokio::select! {
            biased;
            _ = closed.changed() => break,
            permit = calls.clone().acquire_owned() => match permit { Ok(permit) => permit, Err(_) => break },
        };
        // Concurrently, as Tauri runs async commands: a send that spawns a
        // child must not hold a permission reply behind it.
        let (sink, replies) = (sink.clone(), replies.clone());
        let watch = (call.cmd == "watch_docs").then(|| canvas_watch.clone());
        tokio::spawn(crate::analytics::CLIENT_COUNTS.scope(counts, async move {
            let _permit = permit;
            let args = tag_dictation(&call.cmd, call.args, island);
            let reply = match dispatch(&call.cmd, args, sink, watch, figma_credentials).await {
                Ok(ok) => {
                    if island {
                        island_used(&call.cmd);
                    }
                    json!({ "id": call.id, "ok": ok })
                }
                Err(err) => json!({ "id": call.id, "err": err }),
            };
            if !*replies.closed.borrow() {
                replies.reply(call.id, reply);
            }
        }));
    }

    // Dropping its waiters answers every call still out on it.
    {
        let mut host = host();
        if host.as_ref().is_some_and(|h| h.connection == connection) {
            *host = None;
        }
    }
    replies.close();
    drop(replies);
    let _ = writer.await;
    failed.map_or(Ok(()), |e| Err(e.into()))
}

/// Dictation forwarded to the app carries `via`, set here off the hello and
/// never taken from the caller, so only the island's connection counts as the
/// island in `transcribe_audio`'s report.
#[cfg(feature = "desktop")]
fn tag_dictation(cmd: &str, args: Value, island: bool) -> Value {
    if !crate::transcription::HOSTED.contains(&cmd) {
        return args;
    }
    let mut args = match args {
        Value::Object(args) => args,
        _ => serde_json::Map::new(),
    };
    args.remove("via");
    if island {
        args.insert("via".into(), json!("island"));
    }
    Value::Object(args)
}

#[cfg(not(feature = "desktop"))]
fn tag_dictation(_: &str, args: Value, _: bool) -> Value {
    args
}

/// What the island did, counted off its connection rather than a per-call
/// argument, and on the call succeeding. Each is also activity: somebody
/// working through the island all day with Carbon's window hidden is using Carbon.
fn island_used(cmd: &str) {
    let feature = match cmd {
        "island_opened" => "island_open",
        "send_msg" => "island_send",
        "respond_permission" | "answer_questions" => "island_card",
        _ => return,
    };
    crate::analytics::track("feature_used", json!({ "feature": feature }));
    crate::analytics::track_active_day();
}

/// A reply from the host, handed to the call waiting on it.
fn answered(connection: u64, frame: Value) {
    let reply = match frame.get("err") {
        Some(err) => Err(err.clone()),
        None => Ok(frame.get("ok").cloned().unwrap_or(Value::Null)),
    };
    let waiter = frame["reply"].as_u64().and_then(|call| {
        host().as_mut().filter(|h| h.connection == connection).and_then(|h| h.waiting.remove(&call))
    });
    if let Some(waiter) = waiter {
        let _ = waiter.send(reply);
    }
}

/// A command's answer as the wire carries it: the value, or the error as
/// Tauri would have serialized it for a rejected `invoke`.
trait IntoReply {
    fn into_reply(self) -> Result<Value, Value>;
}

impl<T: Serialize, E: Serialize> IntoReply for Result<T, E> {
    fn into_reply(self) -> Result<Value, Value> {
        match self {
            Ok(value) => serde_json::to_value(value).map_err(|e| json!(e.to_string())),
            Err(err) => Err(serde_json::to_value(err).unwrap_or_else(|e| json!(e.to_string()))),
        }
    }
}

/// For a command that cannot fail.
fn ok<T>(value: T) -> Result<T, ()> {
    Ok(value)
}

/// One arm per command: its name, its arguments as `invoke` names them, the
/// call. Rust cannot read a function's parameter names back, which is why the
/// arguments are stated here a second time.
macro_rules! table {
    ($cmd:expr, $args:expr; $( $name:ident ( $($arg:ident : $ty:ty),* $(,)? ) => $call:expr ;)*) => {
        match $cmd {
            $(stringify!($name) => {
                #[derive(Deserialize)]
                #[serde(rename_all = "camelCase")]
                #[allow(non_camel_case_types, dead_code)]
                struct Args { $($arg: $ty),* }
                let args = if $args.is_null() { json!({}) } else { $args };
                #[allow(unused_variables)]
                let Args { $($arg),* } = serde_json::from_value(args)
                    .map_err(|e| json!(format!("invalid arguments to {}: {e}", $cmd)))?;
                IntoReply::into_reply($call)
            })*
            // How a desktop-only command looks from here.
            _ => Err(json!(format!("unknown command {}", $cmd))),
        }
    };
}

/// What the Mac's server answers beyond the core: Remote access, which moved
/// into it from the app, and the restart an update asks for.
#[cfg(feature = "desktop")]
async fn dispatch_mac(cmd: &str, args: Value, sink: Sink) -> Result<Value, Value> {
    table! { cmd, args;
        get_remote_access() => ok(crate::remote_access::get_remote_access());
        set_remote_access(on: bool) => crate::remote_access::set_remote_access(sink, on).await;
        remote_access_token() => crate::remote_access::remote_access_token().await;
        remote_access_qr() => crate::remote_access::remote_access_qr().await;
        restart_when_idle() => ok(restart_when_idle().await);
        transcribe_upload(path: String) => crate::transcription::transcribe_upload(path).await;
    }
}

type CanvasWatch = Arc<std::sync::Mutex<Option<notify::RecommendedWatcher>>>;

/// Session starts can descend through the full agent handshake. Keep the general command table off that stack.
async fn dispatch(cmd: &str, args: Value, sink: Sink, canvas_watch: Option<CanvasWatch>, figma_credentials: bool) -> Result<Value, Value> {
    if cmd != "orchestrate" && cmd != "list_automations" && !cmd.ends_with("_automation") && !cmd.starts_with("atom_") && !cmd.starts_with("board_") {
        return Box::pin(dispatch_core(cmd, args, sink, canvas_watch, figma_credentials)).await;
    }
    table! { cmd, args;
        // `carbon --machine` from an agent on the Mac that added this machine.
        orchestrate(
            line: String, origin: Option<String>, caller: Option<crate::orchestration::Caller>,
            sender: Option<crate::events::MessageSender>, request_fingerprint: Option<String>, request_source: Option<String>,
            ceiling: Option<crate::orchestration::Ceiling>,
        ) => ok(Box::pin(crate::orchestration::answer_forward(
            crate::orchestration::Forward { line, origin, caller, sender, request_fingerprint, request_source, ceiling }, sink,
        )).await);
        list_automations() => crate::automations::list().await;
        preview_automation(schedule: crate::automations::Schedule) => schedule.preview(chrono::Utc::now()).map_err(crate::Fail::from);
        save_automation(id: Option<String>, spec: crate::automations::Spec) => crate::automations::save(id, spec).await;
        enable_automation(id: String, enabled: bool) => crate::automations::enable(id, enabled).await;
        delete_automation(id: String) => crate::automations::delete(id).await;
        run_automation(id: String) => crate::automations::run_now(id, sink).await;
        draft_automation(session_id: String) => crate::automations::draft(session_id).await;
        board_status() => crate::board::status().await;
        board_issue_token(name: String, guest: Option<bool>) => crate::board::issue_token(name, guest).await;
        board_revoke_token(id: String) => crate::board::revoke_token(id).await;
        board_channel(channel: String) => crate::board::channel(channel).await;
        board_allow_channel(channel: String, allowed: bool) => crate::board::allow(channel, allowed).await;
        board_overview() => crate::board::ui::board_overview().await;
        board_owner_profile() => crate::board::ui::board_owner_profile().await;
        board_owner_profile_set(name: String, avatar: Option<String>) => crate::board::ui::board_owner_profile_set(name, avatar).await;
        board_owner_profile_adopt(name: String, avatar: Option<String>) => crate::board::ui::board_owner_profile_adopt(name, avatar).await;
        board_feed(channel: String, before: Option<String>, limit: Option<usize>) => crate::board::ui::board_feed(channel, before, limit).await;
        board_thread(id: String) => crate::board::ui::board_thread(id).await;
        board_set_thread_settled(id: String, settled: bool) => crate::board::ui::board_set_thread_settled(id, settled).await;
        board_post(channel: String, text: String, labels: Option<std::collections::BTreeMap<String, String>>, attachments: Option<Vec<String>>) => crate::board::ui::board_post(channel, text, labels, attachments).await;
        board_reply(id: String, text: String, also_post: bool, attachments: Option<Vec<String>>) => crate::board::ui::board_reply(id, text, also_post, attachments).await;
        board_attach(paths: Vec<String>) => crate::board::ui::board_attach(paths).await;
        board_references(query: String) => crate::board::ui::board_references(query).await;
        board_react(id: String, emoji: String, on: bool) => crate::board::ui::board_react(id, emoji, on).await;
        board_mark_read(channel: Option<String>, thread_id: Option<String>, up_to: String) => crate::board::ui::board_mark_read(channel, thread_id, up_to).await;
        board_inbox(cursor: Option<String>, limit: Option<usize>) => crate::board::ui::board_inbox(cursor, limit).await;
        board_threads(settled: Option<bool>) => crate::board::ui::board_threads(settled).await;
        board_mentions() => crate::board::ui::board_mentions().await;
        board_tasks(channel: Option<String>) => crate::board::ui::board_tasks(channel).await;
        board_task(id: String) => crate::board::ui::board_task(id).await;
        board_make_task(from_post_id: String) => crate::board::ui::board_make_task(from_post_id).await;
        board_create_channel(path: String) => crate::board::ui::board_create_channel(path).await;
        board_channel_move(path: String, before: Option<String>) => crate::board::ui::board_channel_move(path, before).await;
        board_channel_impact(path: String) => crate::board::ui::board_channel_impact(path).await;
        board_archive_channel(path: String) => crate::board::ui::board_archive_channel(path).await;
        board_restore_channel(path: String) => crate::board::ui::board_restore_channel(path).await;
        board_delete_channel(path: String) => crate::board::ui::board_delete_channel(path).await;
        board_release_task(id: String) => crate::board::ui::board_release_task(id).await;
        board_answer_ask(id: String, option_id: Option<String>, answers: Option<HashMap<String, String>>, deny_secret: Option<bool>) => crate::atoms::asks::board_answer_ask(id, option_id, answers, deny_secret).await.map_err(crate::Fail::from);
        board_ask_plan(session_id: String) => ok(crate::atoms::asks::board_ask_plan(&session_id));
        board_retry_task(id: String) => crate::board::board_retry_task(id).await;
        atom_list() => crate::atoms::list().await;
        atom_shared_sync(request: crate::atoms::shared::Request) => crate::atoms::shared::request(request).await;
        atom_own_channel(name: String) => crate::atoms::own_channel(name).await;
        atom_create(name: Option<String>, look: Option<String>, harness: crate::harness::Harness, follows: Option<Vec<crate::atoms::NewFollow>>) => crate::atoms::create(name, look, harness, follows).await;
        atom_rename(id: String, name: String) => crate::atoms::rename(id, name).await;
        atom_look(id: String) => crate::atoms::change_look(id).await;
        atom_set_look(id: String, look: String) => crate::atoms::set_look(id, look).await;
        atom_delete(id: String) => crate::atoms::delete(id).await;
        atom_reset(id: String, harness: Option<crate::harness::Harness>) => crate::atoms::reset(id, harness).await;
        atom_react(id: String, session_id: String, message_id: String, emoji: crate::atoms::MessageReaction, on: bool) => crate::atoms::react(id, session_id, message_id, emoji, on).await.map_err(crate::Fail::from);
        atom_memory(id: String) => crate::atoms::memory(id).await;
        atom_write_memory(id: String, path: String, text: Option<String>, expected: Option<String>) => crate::atoms::write_memory(id, path, text, expected).await;
        atom_save_routine(atom: String, id: Option<String>, spec: crate::atoms::RoutineSpec) => crate::atoms::save_routine(atom, id, spec).await;
        atom_enable_routine(atom: String, id: String, enabled: bool) => crate::atoms::enable_routine(atom, id, enabled).await;
        atom_delete_routine(atom: String, id: String) => crate::atoms::delete_routine(atom, id).await;
        atom_run_routine(atom: String, id: String) => crate::atoms::run_routine(atom, id).await;
        atom_board_enable(id: String, enabled: bool) => crate::atoms::board_enable(id, enabled).await;
        atom_board_follow(id: String, channel: String, follow: bool) => crate::atoms::board_follow(id, channel, follow).await;
        atom_board_follow_mode(id: String, channel: String, mode: crate::atoms::BoardFollowMode) => crate::atoms::board_follow_mode(id, channel, mode).await;
        atom_move(id: String, favorite: bool, before: Option<String>) => crate::atoms::move_atom(id, favorite, before).await;
        atom_import_favorites(ids: Vec<String>) => crate::atoms::import_favorites(ids).await;
    }
}

/// Every core command the desktop exposes, minus the ones that act on the
/// server's own desktop: opening apps and terminals, and the pasteboard.
/// Mac-only modules are not compiled here.
async fn dispatch_core(cmd: &str, args: Value, sink: Sink, canvas_watch: Option<CanvasWatch>, figma_credentials: bool) -> Result<Value, Value> {
    #[cfg(feature = "desktop")]
    if matches!(
        cmd,
        "get_remote_access"
            | "set_remote_access"
            | "remote_access_token"
            | "remote_access_qr"
            | "restart_when_idle"
            | "transcribe_upload"
    ) {
        return dispatch_mac(cmd, args, sink).await;
    }
    // The recorder and model live in the app, so a client with no microphone
    // of its own — the Island — dictates through the app's.
    #[cfg(feature = "desktop")]
    if crate::transcription::HOSTED.contains(&cmd) {
        return host_call(cmd, args).await.unwrap_or_else(|| Err(json!("Open Carbon to dictate.")));
    }
    // The Island's title opens its session in the app's window, which only the
    // app can raise, and the island opens on the session that window shows.
    #[cfg(feature = "desktop")]
    if matches!(cmd, "show_session" | "selected_session") {
        return host_call(cmd, args).await.unwrap_or_else(|| Err(json!("Carbon's window is closed.")));
    }
    // A `carbon-serve` updates itself; the Mac's server follows the app instead.
    #[cfg(not(feature = "desktop"))]
    if matches!(cmd, "update_server" | "restart_now" | "restart_when_idle") {
        return table! { cmd, args;
            update_server(channel: String) => update_server(channel).await;
            restart_now() => ok(restart_now());
            restart_when_idle() => ok(restart_when_idle().await);
        };
    }
    table! { cmd, args;
        // What a connect opens with, asked again by an app whose webview was
        // not yet listening when it connected — `carbon-serve` included, which
        // an app installed after it meets as This Mac.
        live_state() => ok(HUB.live.lock().unwrap_or_else(|e| e.into_inner()).payload(figma_credentials));
        // The app's view of the wakes this server runs for `carbon --machine`,
        // read again on every connect since a mark sent meanwhile is lost.
        wake_state() => ok(crate::wake::snapshot());
        list_secret_requests(session_id: String) => ok(crate::secrets::for_session(&session_id, figma_credentials));
        answer_secret_request(session_id: String, id: String, values: HashMap<String, String>, keep_file: bool) =>
            crate::secrets::answer(&session_id, &id, values, keep_file, figma_credentials, &sink).await;
        deny_secret_request(session_id: String, id: String) =>
            crate::secrets::deny(&session_id, &id, &sink);
        get_feature_flags() => ok(crate::settings::get_feature_flags().await);
        // Sessions.
        send_msg(
            session_id: String, prompt: String, canvas_prompt: Option<crate::CanvasPrompt>, attachment_paths: Vec<String>,
            annotations: Option<Vec<crate::events::AnnotationInput>>,
            harness: Harness, model: ModelId, effort: Option<Effort>,
            permission_mode: ApprovalPolicy, fast: bool, cwd: String,
            branch: Option<String>, use_worktree: bool, worktree_name: Option<String>,
            base_ref: Option<String>, existing_worktree: Option<String>, is_new_session: bool, delivery: Option<crate::session::PromptDelivery>,
        ) => crate::send_msg(
            &session_id, &prompt, canvas_prompt, attachment_paths, annotations, harness, model, effort,
            permission_mode, fast, &cwd, branch.as_deref(), use_worktree,
            worktree_name.as_deref(), base_ref.as_deref(), existing_worktree.as_deref(), is_new_session, delivery, sink,
        ).await;
        interrupt_session(session_id: String) => crate::interrupt_session(&session_id, sink).await;
        list_work_recovery(session_id: Option<String>) => crate::recovery::list_work_recovery(session_id).await;
        recover_work(session_id: String, id: String, action: crate::recovery::RecoveryAction) => crate::recovery::recover_work(session_id, id, action, sink).await;
        dismiss_work_recovery(session_id: String, id: String) => crate::recovery::dismiss_work_recovery(session_id, id, sink).await;
        message_edit_eligibility(session_id: String, event_id: String) => ok(crate::message_edit::message_edit_eligibility(session_id, event_id).await);
        edit_sent_message(session_id: String, event_id: String, prompt: String) => crate::session::manager().edit_sent_message(&session_id, &event_id, &prompt, &sink).await.map_err(crate::Fail::from);
        stop_task(session_id: String, task_id: String) => crate::stop_task(&session_id, &task_id).await;
        context_breakdown(session_id: String) => crate::context_breakdown(&session_id).await;
        cancel_queued(session_id: String) => crate::cancel_queued(&session_id, sink).await;
        steer_queued(session_id: String, message_id: String) => crate::steer_queued(&session_id, &message_id, sink).await;
        respond_permission(session_id: String, request_id: String, option_id: String) =>
            crate::respond_permission(&session_id, &request_id, &option_id, sink).await;
        answer_questions(session_id: String, request_id: String, answers: HashMap<String, String>) =>
            crate::answer_questions(&session_id, &request_id, answers, sink).await;
        mark_session_read(session_id: String, read: bool) => crate::mark_session_read(&session_id, read, sink).await;
        set_session_flags(session_id: String, archived: Option<bool>, pinned: Option<bool>, hidden: Option<bool>, aside: Option<bool>) =>
            crate::set_session_flags(&session_id, archived, pinned, hidden, aside).await;
        rename_session(session_id: String, title: String) => crate::rename_session(session_id, title, sink).await;
        rerun_worktree_setup(session_id: String) => crate::rerun_worktree_setup(&session_id).await;
        delete_session(session_id: String) => crate::delete_session(&session_id).await;
        machine_usage() => ok(crate::machine_usage::sample().await);
        continuation_target(cwd: String) => crate::continuation::target(&cwd).await.map_err(crate::Fail::from);
        capture_continuation(session_id: String, target: String) => crate::continuation::capture(&session_id, &target).await.map_err(crate::Fail::from);
        restore_continuation(cwd: String, transfer: crate::continuation::Transfer) => crate::continuation::restore(&cwd, transfer, sink).await.map_err(crate::Fail::from);
        managed_capture(session_id: String) => crate::continuation::managed::capture(&session_id).await.map_err(crate::Fail::from);
        managed_restore(cwd: String, checkpoint: crate::continuation::managed::Checkpoint, in_place: bool) => crate::continuation::managed::restore(&cwd, checkpoint, in_place, sink).await.map_err(crate::Fail::from);
        managed_install(cwd: String, checkpoint: crate::continuation::managed::Checkpoint, operation: String) => crate::continuation::managed::install_cloud(&cwd, checkpoint, operation, sink).await.map_err(crate::Fail::from);
        managed_outcome(operation: String) => crate::continuation::managed::outcome(operation).await.map_err(crate::Fail::from);
        switch_session_agent(session_id: String, pick: crate::session::AgentPick) =>
            crate::session::manager().switch_agent(&session_id, pick, &sink).await.map_err(crate::Fail::from);
        fork_session(session_id: String, fork_id: String, worktree: bool) =>
            crate::fork_session(&session_id, &fork_id, worktree).await;
        link_session_canvas(session_id: String, path: String) => crate::session_canvases::link_open_file(session_id, path, &sink).await;
        session_index_item(session_id: String) => crate::session_index_item(&session_id).await;
        // A parent's server collecting task results it cannot be pushed.
        task_completions(task_ids: Option<Vec<String>>) =>
            crate::orchestration::tasks::completions(task_ids.unwrap_or_default()).await.map_err(crate::Fail::from);
        task_completion_delivered(task_id: String, delivery: Option<carbon_proto::DeliverySummary>, error: Option<String>) =>
            crate::orchestration::tasks::collected(&task_id, delivery, error).await.map_err(crate::Fail::from);
        // A task's push asking whether its parent session was deleted here.
        session_deleted(session_id: String) =>
            crate::orchestration::inbox::target_deleted(&session_id).await.map_err(crate::Fail::from);
        worktree_disposition(session_id: String) => crate::worktree_disposition(&session_id).await;
        remove_session_worktree(session_id: String) => crate::remove_session_worktree(&session_id).await;
        detach_session(session_id: String) => store::detach_session(&session_id).await;
        set_auto_continue(session_id: String, on: bool) => crate::auto_continue::set_auto_continue(session_id, on, sink).await;
        list_session_index_items(archived: bool) => store::list_session_index_items(archived).await;
        profile_usage() => crate::profile_usage::profile_usage().await;
        token_activity() => crate::token_ledger::token_activity().await;
        agent_records_reading() => crate::token_ledger::agent_records_reading().await;
        set_agent_records_reading(on: bool) => crate::token_ledger::set_agent_records_reading(on).await;
        get_session_by_id(session_id: String, turns: Option<u32>) => store::get_session_by_id(&session_id, turns).await;
        get_session_page(session_id: String, before: u64, turns: u32) => store::get_session_page(&session_id, before, turns, sink).await;
        get_session_since(session_id: String, after: Vec<String>) => store::get_session_since(&session_id, after).await;
        get_session_recovery(session_id: String, after: Vec<String>) => store::get_session_recovery(&session_id, after).await;

        // Agents and models.
        agent_availability() => ok(crate::agent_availability().await);
        list_models(harness: Option<Harness>) => ok(crate::list_models(sink, harness).await);
        refresh_models() => ok(crate::refresh_models().await);
        set_fx_provider(provider: String) => crate::set_fx_provider(provider).await;
        list_slash_commands(cwd: String, harness: Harness) => crate::list_slash_commands(&cwd, harness).await;
        agent_options(harness: Harness, session_id: Option<String>) => ok(crate::agent_options(harness, session_id).await);
        set_agent_option(session_id: String, config_id: String, value: String, remembered: Option<bool>) => crate::set_agent_option(&session_id, &config_id, &value, remembered, sink).await;
        reset_agent_options(session_id: String, config_id: Option<String>) => crate::reset_agent_options(&session_id, config_id.as_deref(), sink).await;
        set_acp_agent_executable(id: String, command: Option<String>) => crate::harness::agents::catalog::set_acp_agent_executable(id, command).await;
        agent_modes(harness: Harness, session_id: Option<String>) => ok(crate::agent_modes(harness, session_id).await);
        set_agent_mode(session_id: String, mode: String) => crate::set_agent_mode(&session_id, &mode, sink).await;
        list_acp_agents(recheck: Option<bool>) => ok(crate::harness::agents::catalog::list_acp_agents(recheck).await);
        set_acp_agent_enabled(id: String, enabled: bool) => crate::harness::agents::catalog::set_acp_agent_enabled(id, enabled).await;
        save_custom_acp_agent(agent: crate::harness::agents::catalog::CustomAgent) => crate::harness::agents::catalog::save_custom_acp_agent(agent).await;
        remove_custom_acp_agent(id: String) => crate::harness::agents::catalog::remove_custom_acp_agent(id).await;
        agent_accounts(cwd: String) => ok(crate::accounts::agent_accounts(cwd).await);
        subscription_usage(refresh: Option<bool>) => ok(crate::subscription_usage::subscription_usage(refresh).await);
        agent_auth_options(harness: Harness, provider: Option<String>) =>
            ok(crate::accounts::agent_auth_options(harness, provider));
        add_agent_account(harness: Harness, provider: Option<String>, auth: String, key: Option<String>) =>
            crate::accounts::add_agent_account(harness, provider, auth, key).await;
        sign_out_agent(harness: Harness, provider: Option<String>) =>
            crate::accounts::sign_out_agent(harness, provider).await;
        check_agent_updates() => ok(crate::agent_updates::check_agent_updates().await);
        update_agent(harness: Harness) => crate::agent_updates::update_agent(harness).await;

        // Settings → MCP and Skills: the agents' own config, read and written.
        list_mcp_servers() => crate::mcp_servers::list_mcp_servers().await;
        list_mcp_mentions(harness: Harness, cwd: String) => crate::mcp_mentions::list_mcp_mentions(harness, cwd).await;
        mcp_server_status() => ok(crate::mcp_servers::mcp_server_status().await);
        start_mcp_login(target: crate::mcp_servers::McpTarget, name: String) => crate::mcp::auth::start_mcp_login(target, name).await;
        mcp_login_status(id: String) => crate::mcp::auth::mcp_login_status(id).await;
        logout_mcp_server(target: crate::mcp_servers::McpTarget, name: String) => crate::mcp::auth::logout_mcp_server(target, name).await;
        save_mcp_server(target: crate::mcp_servers::McpTarget, original: Option<String>, server: crate::mcp_servers::McpServerEntry) =>
            crate::mcp_servers::save_mcp_server(target, original, server).await;
        remove_mcp_server(target: crate::mcp_servers::McpTarget, name: String) =>
            crate::mcp_servers::remove_mcp_server(target, name).await;
        list_skills(discover_pi: Option<bool>) => crate::skills::list_skills(discover_pi).await;
        read_skill(path: String) => crate::skills::read_skill(path).await;
        create_skill(root: String, skill: crate::skills::SkillDocument, shared: Option<bool>) => crate::skills::create_skill(root, skill, shared).await;
        share_skill(path: String) => crate::skills::share_skill(path).await;
        save_skill(path: String, skill: crate::skills::SkillDocument) => crate::skills::save_skill(path, skill).await;
        remove_skill(path: String) => crate::skills::remove_skill(path).await;
        import_skill(root: String, source: String, shared: Option<bool>) => crate::skills::import_skill(root, source, shared).await;

        // Projects and settings.
        list_projects() => crate::projects::list_projects().await;
        add_project(path: String) => crate::projects::add_project(&path).await;
        github_repos() => crate::projects::github_repos().await;
        clone_github_repo(slug: String) => crate::projects::clone_github_repo(slug, sink).await;
        remove_project(path: String) => crate::projects::remove_project(&path).await;
        set_last_selected_project(path: String) => crate::projects::set_last_selected_project(&path).await;
        set_project_space(path: String, space: Option<String>) => crate::projects::set_project_space(&path, space).await;
        move_project(path: String, delta: isize) => crate::projects::move_project(&path, delta).await;
        update_project(path: String, name: String, icon: Option<String>, color: Option<String>, folders: Vec<String>, replace_appearance: Option<bool>) => crate::projects::update_project(&path, name, icon, color, folders, replace_appearance).await;
        set_project_appearance(path: String, icon: Option<String>, color: Option<String>) => crate::projects::set_project_appearance(&path, icon, color).await;
        set_project_pinned(path: String, pinned: bool) => crate::projects::set_project_pinned(&path, pinned).await;
        retag_space(from: String, to: Option<String>) => crate::projects::retag_space(&from, to).await;
        analytics_identity() => ok(crate::analytics::analytics_identity().await);
        track_feature(feature: String, target: Option<crate::BrowserTarget>) => ok(crate::track_feature(feature, target));
        track_render_error(code: Option<u32>, frames: Vec<String>) => ok(crate::track_render_error(code, frames));
        track_active_day() => ok(crate::analytics::track_active_day());
        // The panel opening, which nothing else reaches the server for; counted
        // by `island_used` off the connection, so the call itself does nothing.
        island_opened() => ok(());

        // Git and files.
        list_worktrees(cwd: String) => git::list_worktrees(&cwd).await;
        list_branches(cwd: String) => git::list_branches(&cwd).await;
        fetch_branches(cwd: String) => git::fetch_branches(&cwd).await;
        checkout_branch(cwd: String, branch: String, stash: bool) => git::checkout_branch(&cwd, &branch, stash).await;
        changes_since(cwd: String, baseline: String, head: Option<String>) =>
            git::changes_since(&cwd, &baseline, head.as_deref()).await;
        file_change(cwd: String, base: String, head: String, path: String, old_path: Option<String>) =>
            git::file_change(&cwd, &base, &head, &path, old_path.as_deref()).await;
        head_tree(cwd: String) => ok(crate::head_tree(cwd).await);
        work_status(cwd: String) => ok(crate::work_status(cwd).await);
        log_commits(cwd: String, limit: u32, skip: u32) => git::log_commits(&cwd, limit, skip).await;
        log_branch_commits(cwd: String, limit: u32, skip: u32) => git::log_branch_commits(&cwd, limit, skip).await;
        warm_file_index(cwd: String) => files::warm_file_index(cwd).await;
        search_files(cwd: String, query: String, limit: usize) => files::search_files(cwd, query, limit).await;
        canvas_generate_image(session_id: String, project: String, folder: String, canvas: String, prompt: String, harness: Option<Harness>, accept_plan_usage: bool, layer: Option<String>, fill: Option<String>) => crate::canvas_commands::generate_image(session_id, project, folder, canvas, prompt, harness, accept_plan_usage, layer, fill).await.map_err(|e| e.to_string());
        canvas_place_generated_png(project: String, folder: String, canvas: String, page: String, image: String, layer: Option<String>, fill: Option<String>) => crate::canvas_commands::place_generated_png(project, folder, canvas, page, image, layer, fill, &sink).await.map_err(|e| e.to_string());
        canvas_library(project_path: String) => crate::canvas_library::list(project_path).await;
        canvas_snapshot(png: String) => crate::attachments::canvas_snapshot(png).await.map_err(crate::Fail::from);
        render_canvas_selection(content: String, gzip: bool, layer: String, format: String, viewport: [u16; 2], board_size: [u16; 2], board_font: String) =>
            crate::canvas_commands::render_selection(content, gzip, layer, format, viewport, board_size, board_font).await.map_err(crate::Fail::from);
        read_canvas_document(project_path: String, folder: String, name: String, archived: Option<bool>, include_preview: Option<bool>, gzip: Option<bool>) => crate::canvas_commands::editor_document(project_path, folder, name, archived.unwrap_or(false), include_preview.unwrap_or(false), gzip.unwrap_or(false)).await;
        save_canvas_document_gzip(project_path: String, folder: String, name: String, previous: String, content: String, archived: Option<bool>) => crate::canvas_library::save_gzip(project_path, folder, name, previous, content, archived.unwrap_or(false)).await;
        save_canvas_document(project_path: String, folder: String, name: String, previous: String, content: String, archived: Option<bool>) => crate::canvas_library::save(project_path, folder, name, previous, content, archived.unwrap_or(false)).await;
        change_canvas_library(project_path: String, action: crate::canvas_library::Action) => crate::canvas_commands::change_library(project_path, action, &sink).await;
        remove_canvas_folder(project_path: String, folder: String) => crate::canvas_commands::remove_folder(project_path, folder, &sink).await;
        list_dir(cwd: String, dir: String) => files::list_dir(cwd, dir).await;
        read_file(path: String) => read_file(&path).await;
        // Servers listening on *this* machine, which is the one a forwarded
        // port reaches.
        terminal_open(owner: uuid::Uuid, session_id: String, id: uuid::Uuid, additional: bool) =>
            crate::terminal::open(owner, session_id, id, additional).await;
        terminal_read(owner: uuid::Uuid, session_id: String, id: uuid::Uuid, offset: u64, wait: bool) =>
            crate::terminal::read(owner, &session_id, id, offset, wait).await;
        terminal_write(owner: uuid::Uuid, session_id: String, id: uuid::Uuid, data: String) =>
            crate::terminal::write(owner, &session_id, id, data).await;
        terminal_resize(owner: uuid::Uuid, session_id: String, id: uuid::Uuid, cols: u16, rows: u16) =>
            crate::terminal::resize(owner, &session_id, id, cols, rows);
        terminal_close(owner: uuid::Uuid, session_id: String, id: uuid::Uuid) =>
            crate::terminal::close(move |t| t.owner == owner && t.session == session_id && t.id == id).await;
        terminal_close_owner(owner: uuid::Uuid) => crate::terminal::close(move |t| t.owner == owner).await;
        list_local_servers(session_id: String) => crate::local_servers::list_local_servers(session_id).await;
        share_port(session_id: String, port: u16) => crate::share::share_port(session_id, port).await;
        stop_share(session_id: String, port: u16) => ok(crate::share::stop_share(session_id, port));
        share_ready() => ok(crate::share::share_ready().await);
        read_attachments(paths: Vec<String>) => ok(crate::attachments::read_attachments(paths).await);
        list_drafts() => crate::drafts::list_drafts().await;
        save_draft(draft: Value) => crate::drafts::save_draft(draft).await;
        // The island's ⌘S. Unlike `save_draft`, which the app's own autosave
        // calls on every pause in typing, it says so: nothing else tells the app.
        create_draft(draft: Value) => {
            let saved = crate::drafts::save_draft(draft).await;
            if saved.is_ok() {
                sink.emit(crate::drafts::DRAFTS_CHANGED, ()).ok();
            }
            saved
        };
        delete_draft(id: String) => crate::drafts::delete_draft(id).await;
        read_doc(path: String) => crate::docs::read_doc(path).await;
        list_pages(query: Option<String>, project_path: Option<String>, trashed: Option<bool>) => crate::pages::list_pages(query, project_path, trashed).await;
        read_page(id: String) => crate::pages::read_page(id).await;
        list_linear_documents(query: Option<String>, after: Option<String>) => crate::pages_sync::list_linear_documents(query, after).await;
        read_linear_document(document_id: String) => crate::pages_sync::read_linear_document(document_id).await;
        import_linear_document(document_id: String, project_paths: Vec<String>) => crate::pages_sync::import_linear_document(sink.clone(), document_id, project_paths).await;
        page_sync_status(id: String) => crate::pages_sync::page_sync_status(id).await;
        sync_linear_page(id: String, revision: u64, resolution: Option<String>, expected_remote_updated_at: Option<String>) => crate::pages_sync::sync_linear_page(sink.clone(), id, revision, resolution, expected_remote_updated_at).await;
        unlink_linear_page(id: String, revision: u64) => crate::pages_sync::unlink_linear_page(id, revision).await;
        page_backlinks(id: String, owner: Option<String>, source_owner: Option<String>) => crate::pages::page_backlinks(id, owner, source_owner).await;
        write_space_image(name: String, asset_id: String, offset: u64, data: String, complete: bool) => crate::pages::images::write_space_image(sink.clone(), name, asset_id, offset, data, complete).await;
        list_space_images() => crate::pages::images::list_space_images().await;
        save_recording_video(session_id: String, path: String) => crate::videos::save_recording_video(sink.clone(), session_id, path).await;
        save_space_video(path: String, session_id: Option<String>) => crate::videos::save_space_video(sink.clone(), path, session_id).await;
        list_space_videos() => crate::videos::list_space_videos().await;
        read_space_video(id: String) => crate::videos::read_space_video(id).await;
        delete_space_video(id: String) => crate::videos::delete_space_video(sink.clone(), id).await;
        video_editor_status() => crate::videos::studio::video_editor_status().await;
        setup_video_editor() => crate::videos::studio::setup_video_editor(sink.clone()).await;
        video_agent_config(id: String) => crate::videos::studio::video_agent_config(id).await;
        export_space_video(id: String) => crate::videos::studio::export_space_video(id).await;
        video_export_status(id: String, job_id: String) => crate::videos::studio::video_export_status(id, job_id).await;
        list_video_exports(id: String) => crate::videos::studio::list_video_exports(id).await;
        list_page_assets(id: String) => crate::pages::list_page_assets(id).await;
        write_page_asset(id: String, name: String, asset_id: String, offset: u64, data: String, complete: bool) => crate::pages::write_page_asset(sink.clone(), id, name, asset_id, offset, data, complete).await;
        page_history(id: String) => crate::pages::page_history(id).await;
        read_page_version(id: String, version: u64) => crate::pages::read_page_version(id, version).await;
        restore_page_version(id: String, revision: u64, version: u64) => crate::pages::restore_page_version(sink.clone(), id, revision, version).await;
        create_slide_deck(title: String, markdown: String, project_paths: Vec<String>) => crate::pages::create_slide_deck(sink.clone(), title, markdown, project_paths).await;
        create_page(title: String, markdown: String, project_paths: Vec<String>) => crate::pages::create_page(sink.clone(), title, markdown, project_paths).await;
        update_page(id: String, revision: u64, title: Option<String>, markdown: Option<String>, project_paths: Option<Vec<String>>, favorite: Option<bool>) => crate::pages::update_page(sink.clone(), id, revision, title, markdown, project_paths, favorite).await;
        set_page_trashed(id: String, revision: u64, trashed: bool) => crate::pages::set_page_trashed(sink.clone(), id, revision, trashed).await;
        save_doc(path: String, text: String, expect: Option<String>) => crate::docs::save_doc(path, text, expect).await;
        watch_docs(scope: String, paths: Vec<String>) => {
            let sink = sink.clone();
            // Synchronous and it joins a watcher thread on replace, so off
            // the runtime's workers — the desktop's `(async)` for the same reason.
            tokio::task::spawn_blocking(move || {
                if scope == "canvas" {
                    if let Some(watch) = canvas_watch {
                        *watch.lock().map_err(|err| err.to_string())? = if paths.is_empty() {
                            None
                        } else {
                            Some(crate::docs::file_watcher(sink, paths)?)
                        };
                        return Ok(());
                    }
                }
                crate::docs::watch_docs(sink, scope, paths)
            })
                .await
                .unwrap_or_else(|e| Err(e.to_string()))
        };

        // GitHub and issues.
        prs_for_branch(cwd: String, branch: String) => github::prs_for_branch(cwd, branch).await;
        pr_marks(cwd: String) => github::pr_marks(cwd).await;
        merge_pr(cwd: String, number: u64, method: MergeMethod) => github::merge_pr(cwd, number, method).await;
        delete_branch(cwd: String, number: u64) => github::delete_branch(cwd, number).await;
        reopen_pr(cwd: String, number: u64) => github::reopen_pr(cwd, number).await;
        mark_pr_ready(cwd: String, number: u64) => github::mark_pr_ready(cwd, number).await;
        recheck_gh() => ok(github::recheck_gh().await);
        get_integrations() => ok(issues::get_integrations().await);
        github_repo(cwd: String) => ok(issues::github_repo(cwd).await);
        connect_linear(key: String) => issues::connect_linear(key).await;
        disconnect_linear() => issues::disconnect_linear().await;
        list_issues(query: IssueQuery, limit: usize) => issues::list_issues(query, limit).await;
        get_issue(identifier: String, id: Option<String>) => issues::get_issue(identifier, id).await;
        update_issue(identifier: String, id: String, state_id: Option<String>, priority: Option<IssuePriority>) =>
            issues::update_issue(identifier, id, state_id, priority).await;
        fetch_issue_asset(url: String) => issues::fetch_issue_asset(url).await;
        list_issue_filters(tracker: IssueTracker, repo: Option<String>) => issues::list_issue_filters(tracker, repo).await;
        issue_creation_options(tracker: IssueTracker) => issues::creation::issue_creation_options(tracker).await;
        create_issue(input: issues::creation::CreateIssueInput) => issues::creation::create_issue(input).await;
        prepare_issue_conversation(session_id: String, context: issues::drafting::IssueDraftContext) =>
            issues::drafting::prepare_issue_conversation(session_id, context).await;
        get_issue_review(session_id: String) => issues::drafting::get_issue_review(session_id).await;
        save_issue_review(session_id: String, draft: issues::drafting::IssueReviewInput, expected_revision: Option<u64>) =>
            issues::drafting::save_issue_review(sink.clone(), session_id, draft, expected_revision).await;
        create_conversation_issue(session_id: String, expected_revision: Option<u64>) => issues::drafting::create_conversation_issue(sink.clone(), session_id, expected_revision).await;
        reopen_issue_review(session_id: String) => issues::drafting::reopen_issue_review(sink.clone(), session_id).await;
        unlink_issue(session_id: String, key: String) => issues::unlink_issue(session_id, key).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn board_ui_commands_use_the_core_wire_and_emit_unlogged_changes() {
        let home = std::env::temp_dir().join(format!("carbon-board-ui-wire-{}", uuid::Uuid::now_v7()));
        let hub = Arc::new(Hub::default());
        let published = hub.clone();
        let sink = Sink::new(move |event, payload| published.publish(event, &payload));
        let (_client, mut events) = hub.subscribe(false);
        let _ = events.try_recv().unwrap();
        assert_eq!(dispatch("board_overview", Value::Null, sink.clone(), None, false).await.unwrap()["state"], "off");
        crate::board::start(&home, sink.clone()).await.unwrap();

        async fn call(sink: &Sink, name: &str, args: Value) -> Value {
            dispatch(name, args, sink.clone(), None, false).await.unwrap()
        }
        let channel = call(&sink, "board_create_channel", json!({ "path": "releases" })).await;
        assert_eq!(channel, json!({ "path": "releases", "shared": false, "readers": [], "unread": 0, "followers": [] }));
        let change: Value = serde_json::from_str(&events.try_recv().unwrap().text).unwrap();
        assert_eq!(change, json!({ "event": "board_changed", "payload": { "channels": ["releases"] } }));
        // No Atoms store runs here, and a roster that can't be read never passes for an empty one.
        let refused = dispatch("board_channel_move", json!({ "path": "releases", "before": null }), sink.clone(), None, false).await.unwrap_err();
        assert!(refused.as_str().unwrap().contains("which channels are Atoms' own"), "{refused}");
        assert!(!home.join("board/order.json").exists());
        let post = call(&sink, "board_post", json!({ "channel": "releases", "text": "Ship it", "labels": { "area": "web" } })).await;
        let root = post["id"].as_str().unwrap();
        assert_eq!(post["labels"], json!({ "area": "web" }));
        assert_eq!(post["author"]["kind"], "owner");
        assert_eq!(post["links"], json!([]));
        assert_eq!(call(&sink, "board_feed", json!({ "channel": "releases" })).await["posts"][0]["id"], root);

        let reply = call(&sink, "board_reply", json!({ "id": root, "text": "Working on it", "alsoPost": false })).await;
        let reply_id = reply["id"].as_str().unwrap();
        assert_eq!(reply["re"], root);
        assert_eq!(call(&sink, "board_thread", json!({ "id": reply_id })).await["root"]["id"], root);
        assert_eq!(call(&sink, "board_react", json!({ "id": reply_id, "emoji": "thumbsup", "on": true })).await["reactions"][0]["mine"], true);
        assert_eq!(call(&sink, "board_mark_read", json!({ "threadId": root, "upTo": reply_id })).await, Value::Null);
        let engine = crate::board::engine().unwrap();
        let carbon = crate::board::engine::Caller::new(engine.owner.clone(), Some("carbon".into()));
        let ping = engine.post(&carbon, &json!({ "re": root, "text": format!("Hello @{}", engine.owner.handle) })).unwrap();
        assert_eq!(call(&sink, "board_overview", Value::Null).await["counts"]["mentions"], 1);
        assert_eq!(call(&sink, "board_inbox", Value::Null).await["rows"][0]["latest"]["author"]["kind"], "carbon");
        assert_eq!(call(&sink, "board_threads", Value::Null).await[0]["root"]["id"], root);
        assert_eq!(call(&sink, "board_mentions", Value::Null).await[0]["id"], ping["message"]["id"]);

        while events.try_recv().is_ok() {}
        assert_eq!(call(&sink, "board_set_thread_settled", json!({ "id": reply_id, "settled": true })).await, Value::Null);
        let change: Value = serde_json::from_str(&events.try_recv().unwrap().text).unwrap();
        assert_eq!(change, json!({ "event": "board_changed", "payload": { "channels": ["releases"] } }));
        assert_eq!(call(&sink, "board_threads", Value::Null).await, json!([]));
        assert_eq!(call(&sink, "board_inbox", Value::Null).await["rows"], json!([]));
        assert_eq!(call(&sink, "board_overview", Value::Null).await["counts"]["threads"], 0);
        assert_eq!(call(&sink, "board_threads", json!({ "settled": true })).await[0]["root"]["id"], root);
        let history = call(&sink, "board_thread", json!({ "id": root })).await;
        assert_eq!(history["root"]["settled"], true);
        assert_eq!(history["replies"][0]["id"], reply_id);
        let refused = dispatch("board_reply", json!({ "id": root, "text": "No copy", "alsoPost": true }), sink.clone(), None, false).await.unwrap_err();
        assert_eq!(refused, "Unsettle this thread before replying.");
        assert_eq!(call(&sink, "board_feed", json!({ "channel": "releases" })).await["posts"].as_array().unwrap().len(), 1);
        let reopened = crate::board::engine::Engine::open(&home.join("board"), engine.owner.clone()).unwrap();
        let owner = crate::board::engine::Caller::new(engine.owner.clone(), None);
        assert_eq!(reopened.thread(&owner, root, None, None).unwrap()["message"]["settled"], true);
        assert_eq!(call(&sink, "board_set_thread_settled", json!({ "id": root, "settled": false })).await, Value::Null);
        assert_eq!(call(&sink, "board_threads", json!({ "settled": true })).await, json!([]));
        assert_eq!(call(&sink, "board_reply", json!({ "id": root, "text": "Reopened", "alsoPost": false })).await["re"], root);

        let ask = call(&sink, "board_post", json!({
            "channel": "releases", "text": "Permission request", "labels": { "carbon.ask": "permission" },
        })).await;
        let ask_id = ask["id"].as_str().unwrap();
        let refused = dispatch("board_set_thread_settled", json!({ "id": ask_id, "settled": true }), sink.clone(), None, false).await.unwrap_err();
        assert_eq!(refused, "An Atom request closes when it is answered or the turn ends.");
        assert_eq!(call(&sink, "board_reply", json!({ "id": ask_id, "text": "deny", "alsoPost": false })).await["re"], ask_id);

        let made = call(&sink, "board_make_task", json!({ "fromPostId": root })).await;
        assert_eq!(made["id"], root);
        assert_eq!(made["state"], "ready");
        assert_eq!(call(&sink, "board_tasks", json!({ "channel": "releases" })).await[0]["id"], root);
        engine.claim(&carbon, root, &Value::Null).unwrap();
        assert_eq!(call(&sink, "board_task", json!({ "id": root })).await["task"]["state"], "claimed");
        assert_eq!(call(&sink, "board_release_task", json!({ "id": root })).await, Value::Null);
        engine.by_owner(&crate::board::engine::Caller::new(engine.owner.clone(), None), root, "block", &json!({ "reason": "Wait." })).unwrap();
        assert_eq!(call(&sink, "board_retry_task", json!({ "id": root })).await, Value::Null);
        assert_eq!(call(&sink, "board_task", json!({ "id": root })).await["task"]["state"], "ready");
        assert!(dispatch("board_retry_task", json!({ "id": "missing-run" }), sink.clone(), None, false).await.unwrap_err().is_string());

        assert_eq!(call(&sink, "board_owner_profile", Value::Null).await, json!({ "name": "", "avatar": null }));
        while events.try_recv().is_ok() {}
        let adopted = call(&sink, "board_owner_profile_adopt", json!({ "name": "Ada Lovelace" })).await;
        assert_eq!(adopted["adopted"], true);
        assert_eq!(adopted["owner"]["name"], "Ada Lovelace");
        let change: Value = serde_json::from_str(&events.try_recv().unwrap().text).unwrap();
        assert_eq!(change, json!({ "event": "board_changed", "payload": { "channels": [] } }));
        assert_eq!(call(&sink, "board_owner_profile_adopt", json!({ "name": "Stale" })).await["adopted"], false);
        let profile = json!({ "name": "Ada Byron", "avatar": null });
        assert_eq!(call(&sink, "board_owner_profile_set", profile.clone()).await, profile);
        let change: Value = serde_json::from_str(&events.try_recv().unwrap().text).unwrap();
        assert_eq!(change, json!({ "event": "board_changed", "payload": { "channels": [] } }));
        assert_eq!(call(&sink, "board_owner_profile", Value::Null).await, profile);
        assert_eq!(call(&sink, "board_overview", Value::Null).await["owner"]["name"], "Ada Byron");
        let refused = dispatch("board_owner_profile_set", json!({ "name": "x".repeat(81) }), sink.clone(), None, false).await.unwrap_err();
        assert_eq!(refused, "name: at most 80 characters");

        let log = std::fs::read_to_string(home.join("board/log.jsonl")).unwrap();
        assert!(!log.contains("board_changed"));
        assert!(!log.contains("upTo"));
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn serves_bounded_media_ranges() {
        assert_eq!(file_range("bytes=0-1", 50), Some((0, 2)));
        assert_eq!(file_range("bytes=8-", 9 << 20), Some((8, 2 << 20)));
        assert_eq!(file_range("bytes=-12", 50), Some((38, 12)));
        assert_eq!(file_range("bytes=50-", 50), None);
        assert_eq!(file_range("bytes=-1", 0), None);
    }

    #[tokio::test]
    async fn secret_broadcasts_filter_targets_by_client_capability() {
        let hub = Hub::default();
        let (_legacy_client, mut legacy) = hub.subscribe(false);
        let (_current_client, mut current) = hub.subscribe(true);
        legacy.try_recv().unwrap();
        current.try_recv().unwrap();
        let command = json!({ "target": { "kind": "command" } });
        let figma = json!({ "target": { "kind": "figma_credential" } });
        let requests = json!([command, figma]);
        hub.publish("secret_requests_changed", &json!({ "requests": requests }));
        let legacy: Value = serde_json::from_str(&legacy.try_recv().unwrap().text).unwrap();
        let current: Value = serde_json::from_str(&current.try_recv().unwrap().text).unwrap();
        assert_eq!(legacy["payload"]["requests"], json!([command]));
        assert_eq!(current["payload"]["requests"], requests);
    }

    #[test]
    fn write_deadlines_allow_large_frames_on_slow_links() {
        assert!(write_timeout(2 * 1024 * 1024) > std::time::Duration::from_secs(32));
        assert!(write_timeout(32 * 1024 * 1024) > write_timeout(2 * 1024 * 1024));
    }

    #[tokio::test]
    async fn recovery_replies_and_token_bursts_leave_the_connection_open() {
        let hub = Hub::default();
        let (client, mut outgoing) = hub.subscribe(false);
        let reply: Arc<str> = "r".repeat(2 * 1024 * 1024).into();
        for _ in 0..CLIENT_CALLS { client.send(reply.clone()).unwrap(); }
        let delta = json!({ "payload": { "type": "delta", "delta": "text_delta", "text": "x".repeat(512) } });
        for _ in 0..10_000 { hub.publish("agent_event", &delta); }
        hub.publish("committed", &json!("complete"));
        assert!(!*client.closed.borrow());
        let mut committed = false;
        while let Ok(frame) = outgoing.try_recv() {
            if frame.text.starts_with('{') {
                let value: Value = serde_json::from_str(&frame.text).unwrap();
                committed |= value["event"] == "committed";
                assert_ne!(value["payload"]["payload"]["type"], "delta", "previews give their memory to recovery replies");
            }
        }
        assert!(committed);
    }

    #[tokio::test]
    async fn an_oversized_reply_fails_its_call_without_disconnecting() {
        let (client, mut outgoing) = ClientFrames::new(false);
        client.reply(json!(7), json!({ "id": 7, "ok": "x".repeat(INFLATED_CAP as usize) }));
        let reply: Value = serde_json::from_str(&outgoing.recv().await.unwrap().text).unwrap();
        assert_eq!(reply["id"], 7);
        assert!(reply["err"].as_str().unwrap().contains("stream budget"));
        assert!(!*client.closed.borrow());
        client.send("next frame".into()).unwrap();
    }

    #[tokio::test]
    async fn stream_budget_counts_the_frame_in_flight_and_releases_on_drop() {
        let (client, mut outgoing) = ClientFrames::new(false);
        let frame: Arc<str> = "x".repeat(1024 * 1024).into();
        client.send(frame.clone()).unwrap();
        let sending = outgoing.recv().await.unwrap();
        assert_eq!(client.bytes.available_permits(), CLIENT_BYTES - frame.len());
        drop(sending);
        assert_eq!(client.bytes.available_permits(), CLIENT_BYTES);
        for _ in 0..CLIENT_BYTES / frame.len() { client.send(frame.clone()).unwrap(); }
        assert!(client.send("x".into()).is_none());
        assert!(*client.closed.borrow());
        assert_eq!(client.bytes.available_permits(), 0);
        drop(outgoing);
        assert_eq!(client.bytes.available_permits(), CLIENT_BYTES);
    }

    #[tokio::test]
    async fn a_stalled_subscriber_never_blocks_a_fast_one_and_reconnect_restores_live_state() {
        let hub = Hub::default();
        let (slow, _stalled) = hub.subscribe(false);
        let (fast, mut outgoing) = hub.subscribe(false);
        outgoing.recv().await.unwrap();
        hub.publish("session_status", &json!({ "sessionId": "s", "status": "in_progress" }));
        outgoing.recv().await.unwrap();
        hub.publish("agent_event", &ask("s", "pending"));
        outgoing.recv().await.unwrap();
        hub.publish("agent_event", &json!({ "sessionId": "s", "payload": { "type": "background_tasks_changed", "tasks": [{ "id": "task" }] } }));
        outgoing.recv().await.unwrap();
        hub.publish("queue_changed", &json!({ "sessionId": "s", "queued": [{ "id": "q" }] }));
        outgoing.recv().await.unwrap();
        hub.publish("secret_requests_changed", &json!({ "sessionId": "s", "requests": [] }));
        outgoing.recv().await.unwrap();
        for id in 0..CLIENT_FRAMES * 2 {
            hub.publish("output", &json!(id));
            let received = outgoing.recv().await.unwrap();
            assert_eq!(serde_json::from_str::<Value>(&received.text).unwrap()["payload"], id);
        }
        assert!(*slow.closed.borrow());
        assert!(!*fast.closed.borrow());
        assert!(slow.items.available_permits() == 0);
        let (_reconnected, mut recovered) = hub.subscribe(false);
        hub.publish("output", &json!("after snapshot"));
        let snapshot: Value = serde_json::from_str(&recovered.recv().await.unwrap().text).unwrap();
        assert_eq!(snapshot["event"], "live_state");
        assert_eq!(snapshot["payload"]["asks"][0]["payload"]["requestId"], "pending");
        assert_eq!(snapshot["payload"]["tasks"][0]["payload"]["tasks"][0]["id"], "task");
        assert_eq!(snapshot["payload"]["queued"][0]["queued"][0]["id"], "q");
        let next: Value = serde_json::from_str(&recovered.recv().await.unwrap().text).unwrap();
        assert_eq!(next["payload"], "after snapshot");
    }

    #[tokio::test]
    async fn a_disconnected_reply_reader_closes_without_retaining_more_replies() {
        let (client, outgoing) = ClientFrames::new(false);
        drop(outgoing);
        assert!(client.send("reply".into()).is_none());
        assert!(*client.closed.borrow());
        assert_eq!(client.bytes.available_permits(), CLIENT_BYTES);
    }

    #[tokio::test]
    async fn a_stalled_socket_is_closed_even_while_the_writer_is_blocked() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("ws://{}", listener.local_addr().unwrap());
        let hub = Hub::default();
        let served = hub.clone();
        let server = tokio::spawn(async move {
            let (tcp, _) = listener.accept().await.unwrap();
            connection(tcp, Sink::new(|_, _| {}), served, "tok", Path::new("/nonexistent"), false).await
        });
        let (mut ws, _) = tokio_tungstenite::connect_async(&url).await.unwrap();
        ws.send(Message::text(json!({ "v": PROTOCOL, "token": "tok" }).to_string())).await.unwrap();
        ws.next().await.unwrap().unwrap();
        ws.next().await.unwrap().unwrap();
        let (_fast, mut fast) = hub.subscribe(false);
        fast.recv().await.unwrap();
        let payload = json!("x".repeat(1024 * 1024));
        for _ in 0..256 {
            if server.is_finished() { break; }
            hub.publish("output", &payload);
            fast.recv().await.unwrap();
            tokio::task::yield_now().await;
        }
        tokio::time::timeout(std::time::Duration::from_secs(3), server).await
            .expect("overflow must wake both the blocked writer and the reader").unwrap().unwrap();
        drop(ws);
    }

    #[test]
    fn a_second_start_keeps_the_token() {
        let dir = std::env::temp_dir().join(format!("carbon-serve-token-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("serve-token");

        let first = token_at(&path).unwrap();
        assert_eq!(first.len(), 64);
        assert_eq!(token_at(&path).unwrap(), first);

        for broken in ["", "not a token", &first[..32]] {
            std::fs::write(&path, broken).unwrap();
            let minted = token_at(&path).unwrap();
            assert_ne!(minted, broken, "{broken:?} is not reused");
            assert_eq!(minted.len(), 64);
        }

        std::fs::remove_file(&path).unwrap();
        assert_ne!(token_at(&path).unwrap(), first, "deleting the file rotates");
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn attachment_http_types_keep_html_inert_and_audio_playable() {
        for extension in ["html", "htm"] {
            assert_eq!(content_type(std::path::Path::new(&format!("preview.{extension}"))), "text/plain; charset=utf-8");
        }
        for (extension, mime) in [("wav", "audio/wav"), ("mp3", "audio/mpeg"), ("m4a", "audio/mp4"), ("ogg", "audio/ogg"), ("flac", "audio/flac"), ("aac", "audio/aac"), ("opus", "audio/opus")] {
            assert_eq!(content_type(std::path::Path::new(&format!("audio.{extension}"))), mime);
        }
        assert_eq!(content_type(std::path::Path::new("active.svg")), "application/octet-stream");
    }

    #[test]
    fn local_origins() {
        for origin in [
            "http://localhost:1420",
            "http://127.0.0.1:5173",
            "https://localhost",
            "http://[::1]:8080",
        ] {
            assert!(local_origin(origin), "{origin}");
        }
        for origin in [
            "https://evil.test",
            "http://localhost.evil.test",
            "http://127.0.0.1.evil.test:80",
            "http://evil.test/localhost",
            "file://localhost",
            "null",
        ] {
            assert!(!local_origin(origin), "{origin}");
        }
    }

    #[test]
    fn the_tunnels_own_origin_and_no_other() {
        let file = std::env::temp_dir().join(format!("carbon-tunnel-url-{}", uuid::Uuid::new_v4().simple()));
        assert!(!tunnel_origin("https://a-b-c.trycloudflare.com", &file), "no tunnel, no origin");
        std::fs::write(&file, "https://a-b-c.trycloudflare.com\n").unwrap();
        assert!(tunnel_origin("https://a-b-c.trycloudflare.com", &file));
        for other in ["https://x-y-z.trycloudflare.com", "http://a-b-c.trycloudflare.com", "https://a-b-c.trycloudflare.com.evil.test", ""] {
            assert!(!tunnel_origin(other, &file), "{other}");
        }
        std::fs::write(&file, "").unwrap();
        assert!(!tunnel_origin("", &file), "an empty file names nothing");
        std::fs::remove_file(&file).ok();
    }

    #[cfg(feature = "desktop")]
    #[test]
    fn dictation_via_comes_from_the_connection() {
        let forged = json!({ "via": "island", "path": "/x.wav" });
        assert_eq!(tag_dictation("retry_transcription", forged.clone(), false), json!({ "path": "/x.wav" }));
        assert_eq!(tag_dictation("stop_transcription", Value::Null, true), json!({ "via": "island" }));
        assert_eq!(tag_dictation("send_msg", forged.clone(), false), forged);
    }

    #[test]
    fn hello_names_the_side_behind() {
        let token = "abc";
        assert_eq!(judge_hello(r#"{"v":1,"token":"abc"}"#, token), None);
        assert!(judge_hello(r#"{"v":0,"token":"abc"}"#, token)
            .unwrap()
            .contains("update the Carbon app"));
        assert!(judge_hello(r#"{"v":2,"token":"abc"}"#, token)
            .unwrap()
            .contains("update carbon-serve"));
        // Version is judged before the token, so an old client is told to
        // update rather than that its token is wrong.
        assert!(judge_hello(r#"{"v":0,"token":"nope"}"#, token)
            .unwrap()
            .contains("update the Carbon app"));
        assert_eq!(judge_hello(r#"{"v":1,"token":"abd"}"#, token).as_deref(), Some("wrong token"));
        assert_eq!(judge_hello(r#"{"v":1}"#, token).as_deref(), Some("wrong token"));
        assert!(judge_hello("not json", token).is_some());
    }

    fn ask(session: &str, request: &str) -> Value {
        json!({ "sessionId": session, "payload": { "type": "permission_requested", "requestId": request } })
    }

    fn open(live: &Live) -> Vec<String> {
        live.asks.iter().map(|a| a["payload"]["requestId"].as_str().unwrap().to_string()).collect()
    }

    #[test]
    fn live_state_keeps_only_answerable_asks() {
        let mut live = Live::default();
        live.note("session_status", &json!({ "sessionId": "s", "status": "in_progress" }));
        live.note("agent_event", &ask("s", "r1"));
        live.note("agent_event", &ask("s", "r2"));
        live.note(
            "agent_event",
            &json!({ "sessionId": "s", "payload": { "type": "permission_decided", "requestId": "r1" } }),
        );
        assert_eq!(open(&live), ["r2"]);

        // A background task outlives the turn and its subagent may be asking.
        live.note(
            "agent_event",
            &json!({ "sessionId": "s", "payload": { "type": "background_tasks_changed", "tasks": [{ "id": "t" }] } }),
        );
        live.note("session_status", &json!({ "sessionId": "s", "status": "completed" }));
        assert_eq!(open(&live), ["r2"]);

        // With the last task gone and no turn running, nothing can answer it.
        live.note(
            "agent_event",
            &json!({ "sessionId": "s", "payload": { "type": "background_tasks_changed", "tasks": [] } }),
        );
        assert!(open(&live).is_empty());
        assert!(live.tasks.is_empty());
        assert!(live.snapshot(false).contains("\"live_state\""));
    }

    #[test]
    fn reconnect_keeps_an_async_question_until_its_decision() {
        let mut live = Live::default();
        live.note("agent_event", &json!({ "sessionId":"s", "payload":{
            "type":"questions_asked","requestId":"q","replyAsMessage":true
        }}));
        live.note("session_status", &json!({"sessionId":"s","status":"completed"}));
        assert_eq!(open(&live), ["q"]);
        live.note("agent_event", &json!({ "sessionId":"s", "payload":{
            "type":"permission_decided","requestId":"q"
        }}));
        assert!(open(&live).is_empty());
    }

    #[test]
    fn live_state_holds_the_latest_queue() {
        let mut live = Live::default();
        live.note("queue_changed", &json!({ "sessionId": "s", "queued": [{ "id": "a" }] }));
        live.note("queue_changed", &json!({ "sessionId": "s", "queued": [{ "id": "a" }, { "id": "b" }] }));
        assert_eq!(live.payload(false)["queued"][0]["queued"].as_array().unwrap().len(), 2);
        live.note("queue_changed", &json!({ "sessionId": "s", "queued": [] }));
        assert!(live.queued.is_empty());
    }

    #[tokio::test]
    async fn files_are_served_from_the_two_directories_alone() {
        let home = std::env::temp_dir().join(format!("carbon-serve-test-{}", uuid::Uuid::new_v4()));
        let attachments = home.join("attachments/s");
        std::fs::create_dir_all(&attachments).unwrap();
        std::fs::write(attachments.join("a.png"), b"png").unwrap();
        std::fs::write(home.join("index.json"), b"{}").unwrap();
        let serve = |path: PathBuf| {
            let home = home.clone();
            async move { servable_under(&home, path.to_str().unwrap()).await }
        };

        let inside = attachments.join("a.png");
        assert!(serve(inside.clone()).await.is_some());
        assert!(serve(attachments.join("../../index.json")).await.is_none());
        assert!(serve(home.join("index.json")).await.is_none());
        assert!(serve(PathBuf::from("/etc/passwd")).await.is_none());
        assert_eq!(content_type(&inside), "image/png");

        let board = home.join("board/attachments");
        std::fs::create_dir_all(&board).unwrap();
        for (id, kind) in [("aaaa", "image/png"), ("bbbb", "text/html")] {
            std::fs::write(board.join(id), b"x").unwrap();
            std::fs::write(board.join(format!("{id}.json")), format!(r#"{{"type":"{kind}"}}"#)).unwrap();
        }
        let board = std::fs::canonicalize(&board).unwrap();
        assert!(serve(board.join("aaaa")).await.is_some());
        assert_eq!(served_type(&board.join("aaaa")), "image/png");
        assert_eq!(served_type(&board.join("bbbb")), "application/octet-stream", "an upload's own type never makes it a page");
        std::fs::remove_dir_all(&home).ok();
    }

    /// A streamed body larger than one read lands whole under its own name, as
    /// the app sends it; a wrong token or a path for a name does not.
    #[tokio::test]
    async fn an_upload_lands_under_uploads() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}/upload", listener.local_addr().unwrap());
        tokio::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                tokio::spawn(upload(stream, "tok"));
            }
        });
        let body: Vec<u8> = (0..300_000u32).map(|i| i as u8).collect();
        let post = |token: &'static str, name: &'static str| {
            let (base, body) = (base.clone(), body.clone());
            async move {
                let len = body.len();
                let chunks = futures_util::stream::iter(
                    body.chunks(64 * 1024).map(|c| Ok::<_, std::io::Error>(c.to_vec())).collect::<Vec<_>>(),
                );
                crate::http()
                    .post(base)
                    .query(&[("name", name)])
                    .bearer_auth(token)
                    .header(reqwest::header::CONTENT_LENGTH, len)
                    .body(reqwest::Body::wrap_stream(chunks))
                    .send()
                    .await
                    .unwrap()
            }
        };

        let landed = post("tok", "data.csv").await.text().await.unwrap();
        let uploads = store::get_home_app_dir().await.unwrap().join("attachments/uploads");
        assert!(Path::new(&landed).starts_with(&uploads), "{landed}");
        assert!(landed.ends_with("/data.csv"));
        assert_eq!(std::fs::read(&landed).unwrap(), body);
        std::fs::remove_dir_all(Path::new(&landed).parent().unwrap()).ok();

        assert_eq!(post("nope", "data.csv").await.status(), 401);
        assert_eq!(post("tok", "..").await.status(), 400);
    }

    #[test]
    fn a_frame_deflates_only_when_asked_and_large() {
        let big = json!({ "id": 1, "ok": "tool output ".repeat(4000) }).to_string();
        let Message::Binary(bytes) = frame_out(big.clone(), true) else { panic!("a large frame stayed text") };
        assert!(bytes.len() * 10 < big.len(), "{} of {}", bytes.len(), big.len());
        assert_eq!(frame_in(Message::binary(bytes)).as_deref(), Some(big.as_str()));
        assert!(matches!(frame_out(big, false), Message::Text(_)));
        assert!(matches!(frame_out(r#"{"id":1,"ok":null}"#.into(), true), Message::Text(_)));
        assert_eq!(frame_in(Message::binary(b"not deflate".to_vec())), None);

        // A bomb: ~65KB that inflates past the cap is refused, not expanded.
        let Message::Binary(bomb) = frame_out("0".repeat(INFLATED_CAP as usize + 1), true) else { panic!() };
        assert!(bomb.len() < 1 << 20, "{}", bomb.len());
        assert_eq!(frame_in(Message::binary(bomb)), None);
    }

    /// The whole path: a client's hello asks, the writer compresses an event
    /// past the floor, and only that one; one that never asked reads text.
    #[cfg(feature = "desktop")]
    #[tokio::test]
    async fn a_client_that_asks_gets_large_events_deflated() {
        for deflate in [true, false] {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let url = format!("ws://{}", listener.local_addr().unwrap());
            let hub = Hub::default();
            let served = hub.clone();
            tokio::spawn(async move {
                let (tcp, _) = listener.accept().await.unwrap();
                let sink = Sink::new(|_, _| {});
                connection(tcp, sink, served, "tok", Path::new("/nonexistent"), false).await.ok();
            });
            let (mut ws, _) = tokio_tungstenite::connect_async(&url).await.unwrap();
            ws.send(Message::text(json!({ "v": PROTOCOL, "token": "tok", "deflate": deflate }).to_string()))
                .await
                .unwrap();
            assert!(matches!(ws.next().await, Some(Ok(Message::Text(_)))), "welcome");
            assert!(matches!(ws.next().await, Some(Ok(Message::Text(_)))), "a small snapshot");

            let big = json!({ "event": "agent_event", "payload": "x".repeat(DEFLATE_FLOOR * 2) }).to_string();
            hub.publish("agent_event", &json!("x".repeat(DEFLATE_FLOOR * 2)));
            let frame = ws.next().await.unwrap().unwrap();
            assert_eq!(matches!(frame, Message::Binary(_)), deflate);
            assert_eq!(frame_in(frame).as_deref(), Some(big.as_str()));
        }
    }

    #[tokio::test]
    async fn closing_one_canvas_watch_preserves_another_viewers_watch() {
        let path = std::env::current_exe().unwrap();
        let args = json!({ "scope": "canvas", "paths": [path] });
        let first = CanvasWatch::default();
        let second = CanvasWatch::default();
        let sink = Sink::new(|_, _| {});
        for watch in [&first, &second] {
            dispatch("watch_docs", args.clone(), sink.clone(), Some(watch.clone()), false).await.unwrap();
        }
        dispatch("watch_docs", json!({ "scope": "canvas", "paths": [] }), sink, Some(first.clone()), false).await.unwrap();
        assert!(first.lock().unwrap().is_none());
        assert!(second.lock().unwrap().is_some());
        assert_eq!(Arc::strong_count(&second), 1);
    }

    #[tokio::test]
    async fn unknown_and_malformed_commands_answer_err() {
        let sink = Sink::new(|_, _| {});
        let err = dispatch("browser_open", Value::Null, sink.clone(), None, false).await.unwrap_err();
        assert_eq!(err, json!("unknown command browser_open"));
        let err = dispatch("stop_task", json!({ "sessionId": 1 }), sink, None, false).await.unwrap_err();
        assert!(err.as_str().unwrap().starts_with("invalid arguments to stop_task"));
    }
}
