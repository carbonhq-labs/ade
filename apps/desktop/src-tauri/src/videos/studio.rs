//! OpenMotion Studio (nexu-io/openmotion, pinned) on the server that owns the
//! video, behind a small adapter: Carbon installs the pinned source once,
//! seeds each video's own OpenMotion workspace with the original as one clip,
//! starts OpenMotion's editor daemon for it, and proxies the Studio to the
//! webview through `GET|POST… /studio/<video>/…` with the server's token.
//!
//! Nothing here forks the editor. OpenMotion owns the timeline, its saves,
//! history and the render; Carbon owns where the files live and who may reach
//! them. Every daemon runs with telemetry off and listens on loopback alone.

use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    process::Stdio,
    sync::{Arc, LazyLock},
    time::{Duration, Instant},
};

use http_body_util::{combinators::BoxBody, BodyExt, Full};
use hyper::{
    body::{Bytes, Incoming},
    header::{HeaderValue, AUTHORIZATION, CONTENT_TYPE, COOKIE, HOST, ORIGIN, REFERER},
    Request, Response, StatusCode,
};
use hyper_util::rt::TokioIo;
use serde::Serialize;
use serde_json::{json, Value};
use tokio::{net::TcpStream, process::Command, sync::Mutex};
use ts_rs::TS;

use super::{read_space_video, video_dir, SpaceVideo, ORIGINAL};
use crate::{sink::Sink, store};

/// v0.2.1, the last OpenMotion release whose service is local and file
/// backed; later ones need Postgres, Redis and S3. Fetched by commit, which
/// is what pins its content — GitHub's archive bytes are not promised stable.
pub const OPENMOTION_REPO: &str = "https://github.com/nexu-io/openmotion.git";
pub const OPENMOTION_REV: &str = "34df9b1aeae201c127ce2f7a1db3f42deed486aa";
pub const OPENMOTION_VERSION: &str = "0.2.1";
/// Its `package.json` engines field; `--experimental-strip-types` runs its
/// TypeScript sources directly.
const MIN_NODE: (u32, u32) = (22, 18);
pub const SETUP_EVENT: &str = "video_editor_setup";
/// A daemon nobody has asked anything of for this long is asked to stop. It
/// refuses while an export runs, and is asked again next sweep.
const IDLE: Duration = Duration::from_secs(30 * 60);

#[derive(Debug, Clone, Copy, PartialEq, Serialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export, export_to = "events.ts")]
pub enum EditorState {
    Missing,
    Installing,
    Ready,
    Failed,
}

#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "events.ts")]
pub struct VideoEditorStatus {
    pub state: EditorState,
    /// What setup is doing now, in words the reader sees.
    pub stage: Option<String>,
    pub error: Option<String>,
    pub version: String,
}

static SETUP: std::sync::Mutex<Option<VideoEditorStatus>> = std::sync::Mutex::new(None);

fn status(state: EditorState, stage: Option<&str>, error: Option<String>) -> VideoEditorStatus {
    VideoEditorStatus { state, stage: stage.map(str::to_string), error, version: OPENMOTION_VERSION.into() }
}

/// The runtime, shared by every home on this machine that shares a config
/// directory: it is ~1GB with its pinned FFmpeg and Chrome, and nothing in it
/// is per user data.
async fn runtime_root() -> Result<PathBuf, String> {
    let dir = store::config_dir().await.map_err(|e| e.to_string())?.join("openmotion").join(&OPENMOTION_REV[..12]);
    tokio::fs::create_dir_all(&dir).await.map_err(|e| e.to_string())?;
    Ok(dir)
}

async fn installed() -> Option<PathBuf> {
    let root = runtime_root().await.ok()?;
    let marker = tokio::fs::read_to_string(root.join("ready")).await.ok()?;
    (marker.trim() == OPENMOTION_REV).then(|| root.join("src"))
}

/// Whether the editor can open here, and if not, how far setup got.
pub async fn video_editor_status() -> Result<VideoEditorStatus, String> {
    if installed().await.is_some() {
        return Ok(status(EditorState::Ready, None, None));
    }
    Ok(SETUP.lock().unwrap().clone().unwrap_or_else(|| status(EditorState::Missing, None, None)))
}

/// Starts the one-time install on this server, answering at once; progress
/// arrives as `video_editor_setup`. Asked again while it runs, it answers the
/// install already under way.
pub async fn setup_video_editor(sink: Sink) -> Result<VideoEditorStatus, String> {
    let current = video_editor_status().await?;
    if matches!(current.state, EditorState::Ready | EditorState::Installing) {
        return Ok(current);
    }
    let started = status(EditorState::Installing, Some("Starting"), None);
    {
        let mut setup = SETUP.lock().unwrap();
        if let Some(active) = setup.as_ref().filter(|s| s.state == EditorState::Installing) {
            return Ok(active.clone());
        }
        *setup = Some(started.clone());
    }
    tokio::spawn(async move {
        let report = |s: VideoEditorStatus| {
            *SETUP.lock().unwrap() = Some(s.clone());
            let _ = sink.emit(SETUP_EVENT, &s);
        };
        let finished = match install(&report).await {
            Ok(()) => status(EditorState::Ready, None, None),
            Err(e) => status(EditorState::Failed, None, Some(e)),
        };
        report(finished);
    });
    Ok(started)
}

struct Node {
    bin: PathBuf,
    dir: PathBuf,
}

/// The `node` this server's agents would find, at the version OpenMotion
/// needs, or the sentence telling the reader what to install.
async fn node() -> Result<Node, String> {
    let missing = format!(
        "The video editor needs Node.js {}.{} or later on this server. Install it from nodejs.org, then set up again.",
        MIN_NODE.0, MIN_NODE.1
    );
    let bin = crate::binpath::resolve_acp_agent("node", None).await.ok_or_else(|| missing.clone())?;
    let out = crate::binpath::command(&bin).arg("-v").output().await.map_err(|_| missing.clone())?;
    let version = String::from_utf8_lossy(&out.stdout).trim().trim_start_matches('v').to_string();
    let mut parts = version.split('.').filter_map(|p| p.parse::<u32>().ok());
    let (major, minor) = (parts.next().unwrap_or(0), parts.next().unwrap_or(0));
    if (major, minor) < MIN_NODE {
        return Err(format!("{missing} This server has Node.js {version}."));
    }
    let dir = bin.parent().map(Path::to_path_buf).unwrap_or_default();
    Ok(Node { bin, dir })
}

/// What every OpenMotion process Carbon starts runs under: its own `node` on
/// `PATH`, and its telemetry switched off by the variables it honours.
fn openmotion_env(command: &mut Command, node: &Node) {
    command
        .env("PATH", crate::binpath::child_path(vec![node.dir.clone()]))
        .env("OPENMOTION_TELEMETRY", "0")
        .env("DO_NOT_TRACK", "1")
        .env("npm_config_update_notifier", "false")
        .env("npm_config_fund", "false")
        .env("npm_config_audit", "false");
}

async fn run(log: &Path, dir: &Path, node: &Node, program: &Path, args: &[&str], limit: Duration) -> Result<(), String> {
    let file = std::fs::OpenOptions::new().create(true).append(true).open(log).map_err(|e| e.to_string())?;
    let mut command = crate::binpath::command(program);
    command
        .args(args)
        .current_dir(dir)
        .stdin(Stdio::null())
        .stdout(file.try_clone().map_err(|e| e.to_string())?)
        .stderr(file)
        .kill_on_drop(true);
    openmotion_env(&mut command, node);
    let name = format!("{} {}", program.file_name().and_then(|n| n.to_str()).unwrap_or("?"), args.join(" "));
    let (mut child, _tree) = crate::local_servers::ProcessTree::spawn(&mut command).map_err(|e| format!("could not run `{name}`: {e}"))?;
    let status = tokio::time::timeout(limit, child.wait())
        .await
        .map_err(|_| format!("`{name}` took too long"))?
        .map_err(|e| format!("could not run `{name}`: {e}"))?;
    if status.success() {
        return Ok(());
    }
    let tail = tokio::fs::read_to_string(log).await.unwrap_or_default();
    let tail: String = tail.lines().rev().take(12).collect::<Vec<_>>().into_iter().rev().collect::<Vec<_>>().join("\n");
    Err(format!("`{name}` failed:\n{tail}"))
}

/// Fetches the pinned commit, installs its locked dependencies, builds the
/// Studio and has OpenMotion's own fetcher download its pinned FFmpeg,
/// FFprobe and Chrome, each checked against the SHA-256 its lock names.
/// Built in `src.partial` and renamed, so a failed install is never "ready".
async fn install(report: &(dyn Fn(VideoEditorStatus) + Send + Sync)) -> Result<(), String> {
    let _held = store::lock_across_processes("openmotion-setup").await;
    if installed().await.is_some() {
        return Ok(());
    }
    let step = |stage: &str| report(status(EditorState::Installing, Some(stage), None));
    let node = node().await?;
    let root = runtime_root().await?;
    let partial = root.join("src.partial");
    let _ = tokio::fs::remove_dir_all(&partial).await;
    tokio::fs::create_dir_all(&partial).await.map_err(|e| e.to_string())?;
    let log = root.join("setup.log");
    let _ = tokio::fs::write(&log, format!("OpenMotion {OPENMOTION_VERSION} ({OPENMOTION_REV})\n")).await;
    let git = PathBuf::from("git");
    let minutes = |m: u64| Duration::from_secs(m * 60);

    step("Downloading OpenMotion");
    run(&log, &partial, &node, &git, &["init", "-q"], minutes(1)).await?;
    run(&log, &partial, &node, &git, &["fetch", "-q", "--depth", "1", OPENMOTION_REPO, OPENMOTION_REV], minutes(10)).await?;
    run(&log, &partial, &node, &git, &["-c", "advice.detachedHead=false", "checkout", "-q", "FETCH_HEAD"], minutes(2)).await?;
    let head = crate::binpath::command(&git).args(["rev-parse", "HEAD"]).current_dir(&partial).output().await.map_err(|e| e.to_string())?;
    if String::from_utf8_lossy(&head.stdout).trim() != OPENMOTION_REV {
        return Err("The OpenMotion download is not the pinned commit.".into());
    }

    let npm = node.dir.join(if cfg!(windows) { "npm.cmd" } else { "npm" });
    step("Installing its dependencies");
    run(&log, &partial, &node, &npm, &["ci", "--no-audit", "--no-fund"], minutes(20)).await?;
    step("Building the editor");
    run(&log, &partial, &node, &npm, &["run", "build:studio"], minutes(15)).await?;

    // OpenMotion's own npm-install manifest: it names the pinned native
    // runtime and where to keep it, and OpenMotion reads it back at start.
    let lock: Value = serde_json::from_slice(
        &tokio::fs::read(partial.join("scripts/runtime-lock.json")).await.map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    let manifest = json!({ "schemaVersion": 1, "runtime": lock, "cacheDirectory": root.join("native") });
    tokio::fs::write(partial.join(".npm-install.json"), manifest.to_string()).await.map_err(|e| e.to_string())?;
    tokio::fs::write(partial.join(LAUNCHER), LAUNCHER_SOURCE).await.map_err(|e| e.to_string())?;

    step("Downloading FFmpeg and Chrome for export");
    let fetcher = partial.join("scripts/npm-runtime.mjs");
    let partial_arg = partial.to_string_lossy().into_owned();
    run(&log, &partial, &node, &node.bin, &[&fetcher.to_string_lossy(), &partial_arg, "browser", "ffmpeg", "ffprobe"], minutes(20)).await?;

    step("Finishing");
    let src = root.join("src");
    let _ = tokio::fs::remove_dir_all(&src).await;
    tokio::fs::rename(&partial, &src).await.map_err(|e| e.to_string())?;
    tokio::fs::write(root.join("ready"), OPENMOTION_REV).await.map_err(|e| e.to_string())?;
    Ok(())
}

/// The adapter's one line of JavaScript: OpenMotion's own `ensureEditor`,
/// which starts its daemon for a workspace (or finds the one running) and
/// answers where it listens and the token its private API wants.
const LAUNCHER: &str = "carbon-launch.mjs";
const LAUNCHER_SOURCE: &str = r#"// Written by Carbon. Starts OpenMotion's editor daemon for one workspace.
const { ensureEditor } = await import(new URL('./editor-runtime.ts', import.meta.url));
const editor = await ensureEditor(process.argv[2]);
process.stdout.write(JSON.stringify({ endpoint: editor.endpoint, token: editor.token }));
"#;

fn studio_dir(video_dir: &Path) -> PathBuf {
    video_dir.join("studio")
}

fn project_dir(video_dir: &Path, id: &str) -> PathBuf {
    studio_dir(video_dir).join("projects").join(id)
}

const SEEDED: &str = ".carbon-seeded.html";
const CLIP: &str = "assets/recording.mp4";

/// The first timeline: the original as one muted clip filling a composition
/// of its own size. OpenMotion stamps `data-hf-id`s in on first load.
fn seed_html(video: &SpaceVideo) -> String {
    let seconds = video.duration_ms as f64 / 1000.0;
    let title = video.title.replace('&', "&amp;").replace('<', "&lt;");
    format!(
        r#"<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>{title}</title>
<script src="assets/gsap.min.js"></script>
<style>body{{margin:0}}#main{{position:relative;width:{w}px;height:{h}px;overflow:hidden;background:#000}}#recording{{position:absolute;inset:0;width:100%;height:100%;object-fit:contain}}</style></head>
<body><div id="main" data-composition-id="main" data-start="0" data-duration="{seconds}" data-width="{w}" data-height="{h}" data-fps="30">
<video id="recording" class="clip" src="{CLIP}" muted playsinline data-start="0" data-duration="{seconds}" data-track-index="0" data-media-start="0"></video>
</div>
<script>window.__timelines = {{main: gsap.timeline({{paused:true}})}};</script></body></html>
"#,
        w = video.width,
        h = video.height,
    )
}

/// The workspace OpenMotion opens for a video, created on first open: its
/// catalog naming this one project, and the project itself. The clip is a
/// copy of the original, so nothing OpenMotion does can reach the original.
async fn ensure_project(dir: &Path, video: &SpaceVideo, src: &Path) -> Result<PathBuf, String> {
    let studio = studio_dir(dir);
    if tokio::fs::try_exists(studio.join("projects.json")).await.unwrap_or(false) {
        return Ok(studio);
    }
    let staging = dir.join(format!(".studio-{}", uuid::Uuid::new_v4()));
    let made = async {
        let project = staging.join("projects").join(&video.id);
        tokio::fs::create_dir_all(project.join("assets")).await?;
        tokio::fs::copy(src.join("node_modules/gsap/dist/gsap.min.js"), project.join("assets/gsap.min.js")).await?;
        let clip = project.join(CLIP);
        tokio::fs::copy(dir.join(ORIGINAL), &clip).await?;
        super::make_writable_file(&clip).await?;
        let config = json!({
            "$schema": "https://hyperframes.heygen.com/schema/hyperframes.json",
            "paths": { "blocks": "compositions", "components": "compositions/components", "assets": "assets" },
        });
        tokio::fs::write(project.join("hyperframes.json"), serde_json::to_vec_pretty(&config)?).await?;
        let html = seed_html(video);
        tokio::fs::write(project.join("index.html"), &html).await?;
        tokio::fs::write(staging.join(SEEDED), &html).await?;
        let now = chrono_millis();
        let entry = json!({ "id": video.id, "title": video.title, "createdAt": now });
        let catalog = json!({
            "activeId": video.id,
            "projects": [entry],
            "sessions": [{ "id": video.id, "title": video.title, "mode": "motion", "createdAt": now,
                "artifacts": [{ "id": video.id, "kind": "motion-project", "projectId": video.id, "title": video.title }] }],
            "activeSessionId": video.id,
        });
        tokio::fs::write(staging.join("projects.json"), catalog.to_string()).await?;
        Ok::<_, std::io::Error>(())
    }
    .await;
    if let Err(e) = made {
        let _ = tokio::fs::remove_dir_all(&staging).await;
        return Err(format!("Could not prepare the video for editing: {e}"));
    }
    if let Err(e) = tokio::fs::rename(&staging, &studio).await {
        let _ = tokio::fs::remove_dir_all(&staging).await;
        if !tokio::fs::try_exists(studio.join("projects.json")).await.unwrap_or(false) {
            return Err(format!("Could not prepare the video for editing: {e}"));
        }
    }
    Ok(studio)
}

fn stamp(time: std::time::SystemTime) -> String {
    chrono::DateTime::<chrono::Utc>::from(time).to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

fn chrono_millis() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64)
}

/// The seeded markup with OpenMotion's element ids taken out, which is what
/// tells a timeline someone edited from one OpenMotion only opened.
fn without_ids(html: &str) -> String {
    let mut out = String::with_capacity(html.len());
    let mut rest = html;
    while let Some(at) = rest.find(" data-hf-id=\"") {
        out.push_str(&rest[..at]);
        let after = &rest[at + 13..];
        rest = after.find('"').map_or("", |end| &after[end + 1..]);
    }
    out.push_str(rest);
    out
}

/// When the timeline was last saved, if it differs from the seeded one.
pub(crate) async fn edited_at(dir: &Path, id: &str) -> Option<String> {
    let index = project_dir(dir, id).join("index.html");
    let current = tokio::fs::read_to_string(&index).await.ok()?;
    let seeded = tokio::fs::read_to_string(studio_dir(dir).join(SEEDED)).await.ok()?;
    if without_ids(&current) == without_ids(&seeded) {
        return None;
    }
    let modified = tokio::fs::metadata(&index).await.ok()?.modified().ok()?;
    Some(stamp(modified))
}

#[derive(Clone)]
struct Editor {
    port: u16,
    endpoint: String,
    token: String,
}

/// One slot per video, so two tabs opening one video start one daemon.
static EDITORS: LazyLock<std::sync::Mutex<HashMap<String, Arc<Mutex<Option<Editor>>>>>> = LazyLock::new(Default::default);
static LAST_USED: LazyLock<std::sync::Mutex<HashMap<String, Instant>>> = LazyLock::new(Default::default);
static SWEEPER: std::sync::Once = std::sync::Once::new();

const NOT_SET_UP: &str = "The video editor is not set up on this server yet.";

async fn healthy(editor: &Editor) -> bool {
    crate::http()
        .get(format!("{}editor-api/health", editor.endpoint))
        .bearer_auth(&editor.token)
        .timeout(Duration::from_secs(3))
        .send()
        .await
        .is_ok_and(|r| r.status().is_success())
}

fn parse_editor(raw: &[u8]) -> Option<Editor> {
    let value: Value = serde_json::from_slice(raw).ok()?;
    let endpoint = value["endpoint"].as_str()?.to_string();
    let url = reqwest::Url::parse(&endpoint).ok()?;
    // OpenMotion's own discovery refuses anything but loopback; so does this.
    if url.host_str() != Some("127.0.0.1") || url.scheme() != "http" {
        return None;
    }
    Some(Editor { port: url.port()?, endpoint, token: value["token"].as_str()?.to_string() })
}

/// The running daemon for a video, started (and its project opened) if none
/// is. Seeds the workspace on the first open.
async fn ensure_editor(id: &str) -> Result<Editor, String> {
    super::valid_id(id)?;
    let slot = EDITORS.lock().unwrap().entry(id.to_string()).or_default().clone();
    let mut slot = slot.lock().await;
    LAST_USED.lock().unwrap().insert(id.to_string(), Instant::now());
    SWEEPER.call_once(|| {
        tokio::spawn(sweep());
    });
    if let Some(editor) = slot.as_ref() {
        if healthy(editor).await {
            return Ok(editor.clone());
        }
    }
    let src = installed().await.ok_or(NOT_SET_UP)?;
    let dir = video_dir(id).await?;
    let video = read_space_video(id.to_string()).await?;
    let studio = ensure_project(&dir, &video, &src).await?;
    let registry = studio.join(".editor-runtime/runtime.json");
    if let Some(editor) = tokio::fs::read(&registry).await.ok().as_deref().and_then(parse_editor) {
        if healthy(&editor).await {
            *slot = Some(editor.clone());
            return Ok(editor);
        }
    }
    let node = node().await?;
    let mut command = crate::binpath::command(&node.bin);
    command
        .arg("--experimental-strip-types")
        .arg(src.join(LAUNCHER))
        .arg(&studio)
        .current_dir(&src)
        .env("MOTION_DATA_DIR", &studio)
        .stdin(Stdio::null())
        .kill_on_drop(true);
    openmotion_env(&mut command, &node);
    command.stdout(Stdio::piped()).stderr(Stdio::piped());
    let (child, tree) = crate::local_servers::ProcessTree::spawn(&mut command).map_err(|e| format!("Could not start the video editor: {e}"))?;
    let out = tokio::time::timeout(Duration::from_secs(120), child.wait_with_output())
        .await
        .map_err(|_| "The video editor took too long to start.".to_string())?
        .map_err(|e| format!("Could not start the video editor: {e}"))?;
    let editor = parse_editor(&out.stdout).ok_or_else(|| {
        let err = String::from_utf8_lossy(&out.stderr);
        format!("The video editor did not start: {}", err.lines().last().unwrap_or("no output"))
    })?;
    tree.disarm().map_err(|e| e.to_string())?;
    // Opens the native Studio on this project before the page asks for it.
    private(&editor, "/editor-api/preview", json!({ "projectId": id }), Duration::from_secs(120)).await?;
    *slot = Some(editor.clone());
    Ok(editor)
}

async fn private(editor: &Editor, route: &str, body: Value, limit: Duration) -> Result<Value, String> {
    let response = crate::http()
        .post(format!("{}{}", editor.endpoint, route.trim_start_matches('/')))
        .bearer_auth(&editor.token)
        .json(&body)
        .timeout(limit)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let ok = response.status().is_success();
    let value: Value = response.json().await.map_err(|e| e.to_string())?;
    if ok {
        Ok(value)
    } else {
        Err(value["error"].as_str().unwrap_or("the video editor refused").to_string())
    }
}

/// One of OpenMotion's own project tools, run by its daemon under the same
/// revision checks and history the Studio's saves go through.
async fn tool(editor: &Editor, name: &str, arguments: Value) -> Result<Value, String> {
    let reply = private(editor, "/editor-api/tools/call", json!({ "name": name, "arguments": arguments }), Duration::from_secs(300)).await?;
    Ok(reply["result"].clone())
}

/// Holds the startup lock until a deleted workspace has moved out of the gallery.
pub(crate) async fn stop_editor(id: &str, move_to: Option<&Path>) -> Result<(), String> {
    let dir = video_dir(id).await?;
    let slot = EDITORS.lock().unwrap().entry(id.to_string()).or_default().clone();
    let mut running = slot.lock().await;
    let editor = match running.as_ref() {
        Some(editor) => Some(editor.clone()),
        None => tokio::fs::read(studio_dir(&dir).join(".editor-runtime/runtime.json"))
            .await.ok().as_deref().and_then(parse_editor),
    };
    if let Some(editor) = editor {
        if healthy(&editor).await {
            private(&editor, "/editor-api/shutdown", json!({}), Duration::from_secs(10)).await?;
        }
    }
    *running = None;
    if let Some(destination) = move_to {
        match tokio::fs::rename(&dir, destination).await {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(e.to_string()),
        }
    }
    LAST_USED.lock().unwrap().remove(id);
    let mut editors = EDITORS.lock().unwrap();
    if Arc::strong_count(&slot) == 2 {
        editors.remove(id);
    }
    Ok(())
}

async fn sweep() {
    loop {
        tokio::time::sleep(Duration::from_secs(5 * 60)).await;
        let idle: Vec<String> = LAST_USED
            .lock()
            .unwrap()
            .iter()
            .filter(|(_, at)| at.elapsed() > IDLE)
            .map(|(id, _)| id.clone())
            .collect();
        for id in idle {
            let _ = stop_editor(&id, None).await;
        }
    }
}

/// Whether a request line is for the Studio route.
pub fn is_route(line: &str) -> bool {
    line.split(' ').nth(1).is_some_and(|target| target.starts_with("/studio/"))
}

const BRIDGE: &str = "/motion-api/phase1/call";

fn bridge_call_allowed(id: &str, body: &[u8]) -> bool {
    let Ok(call) = serde_json::from_slice::<Value>(body) else { return false };
    let args = &call["arguments"];
    args["projectId"] == id
        && call["name"] == "openmotion_manage_project"
        && args["action"] == "comments"
        && args["operation"] == "list"
}

/// The embedded Studio only needs local timeline operations. OpenMotion also
/// serves cloud generators, local tools and account settings on the same host.
fn allowed(id: &str, method: &hyper::Method, path: &str) -> bool {
    let read = *method == hyper::Method::GET || *method == hyper::Method::HEAD;
    if read {
        if matches!(path, "/" | "/favicon.svg" | "/api/projects" | "/api/fonts"
            | "/api/runtime.js" | "/motion-api/projects" | "/motion-api/project/status"
            | "/motion-api/runtime" | "/api/vendor/npm/gsap@3.15.0/dist/MotionPathPlugin.min.js")
            || path.strip_prefix("/design-api/sessions/") == Some(id) {
            return true;
        }
        if let Some(asset) = path.strip_prefix("/editor-assets/") {
            return asset.split_once('.').is_some_and(|(stem, _)| !stem.is_empty())
                && asset.bytes().all(|c| c.is_ascii_alphanumeric() || b"-_.".contains(&c)) && !asset.contains("..");
        }
    }
    if *method == hyper::Method::POST && matches!(path, BRIDGE | "/motion-api/preview/open") {
        return true;
    }
    let Some(rest) = path.strip_prefix("/api/projects/") else { return false };
    let (project, route) = rest.split_once('/').unwrap_or((rest, ""));
    if project != id { return false; }
    match method.as_str() {
        "GET" | "HEAD" => matches!(route, "" | "preview" | "history" | "renders" | "lint" | "selection"
            | "files/index.html" | "files/hyperframes.json" | "files/.hyperframes%2Fstudio-motion.json"
            | "preview/assets/recording.mp4" | "preview/assets/gsap.min.js"
            | "gsap-animations/index.html" | "thumbnail/index.html"),
        "PUT" => matches!(route, "files/index.html" | "files/.hyperframes%2Fstudio-motion.json" | "selection"),
        "POST" => matches!(route, "history/claim" | "history/undo" | "history/step" | "history/restore"
            | "history/checkpoint" | "history/pin" | "gsap-mutations/index.html"
            | "file-mutations/probe-elements/index.html" | "file-mutations/probe-element/index.html"
            | "file-mutations/patch-element/index.html" | "file-mutations/remove-element/index.html"
            | "file-mutations/split-element/index.html" | "file-mutations/patch-elements-batch/index.html"),
        _ => false,
    }
}

/// What a Studio document may reach: its own origin and nothing else, so
/// nothing in it can send a recording anywhere Carbon did not put it.
const CSP: &str = "default-src 'self' blob: data:; script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:; \
style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; media-src 'self' blob: data:; \
font-src 'self' data:; connect-src 'self'; frame-src 'self' blob:; worker-src 'self' blob:; \
object-src 'none'; form-action 'self'; base-uri 'self'";

type Body = BoxBody<Bytes, hyper::Error>;

fn plain(status: StatusCode, text: &str) -> Response<Body> {
    let body = Full::new(Bytes::from(text.to_string())).map_err(|never| match never {}).boxed();
    let mut res = Response::new(body);
    *res.status_mut() = status;
    res.headers_mut().insert(CONTENT_TYPE, HeaderValue::from_static("text/plain; charset=utf-8"));
    res
}

/// Serves one connection of the Studio route: `<METHOD> /studio/<video>/<path>`
/// with `Authorization: Bearer <token>`, forwarded to that video's daemon with
/// its own loopback `Host` and `Origin` and the body streamed both ways.
/// One request per connection, so a pooled client never sends another route
/// down a connection this handler holds.
pub async fn serve_route(stream: TcpStream, token: Arc<str>) {
    let service = hyper::service::service_fn(move |req: Request<Incoming>| {
        let token = token.clone();
        async move { Ok::<_, hyper::Error>(route(req, &token).await) }
    });
    let _ = hyper::server::conn::http1::Builder::new()
        .keep_alive(false)
        .serve_connection(TokioIo::new(stream), service)
        .await;
}

async fn route(mut req: Request<Incoming>, token: &str) -> Response<Body> {
    let bearer = req
        .headers()
        .get(AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .unwrap_or_default();
    if !crate::serve::same_token(bearer, token) {
        return plain(StatusCode::UNAUTHORIZED, "");
    }
    let target = req.uri().path_and_query().map(|p| p.as_str().to_string()).unwrap_or_default();
    let Some(rest) = target.strip_prefix("/studio/") else { return plain(StatusCode::NOT_FOUND, "") };
    let (id, path) = rest.split_at(rest.find('/').unwrap_or(rest.len()));
    let path = if path.is_empty() { "/" } else { path };
    if super::valid_id(id).is_err() {
        return plain(StatusCode::NOT_FOUND, "");
    }
    if path == "/carbon/agent-revision" && req.method() == hyper::Method::GET {
        let Ok(dir) = video_dir(id).await else { return plain(StatusCode::NOT_FOUND, "") };
        let versions = studio_dir(&dir).join("phase1/versions").join(format!("{id}.json"));
        let stamp = match tokio::fs::metadata(versions).await {
            Ok(meta) => meta.modified().ok().and_then(|at| at.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|at| at.as_nanos().to_string()).unwrap_or_default(),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
            Err(_) => return plain(StatusCode::INTERNAL_SERVER_ERROR, ""),
        };
        let mut res = plain(StatusCode::OK, &stamp);
        res.headers_mut().insert("cache-control", HeaderValue::from_static("no-store"));
        return res;
    }
    if !allowed(id, req.method(), path.split('?').next().unwrap_or_default()) {
        return plain(StatusCode::FORBIDDEN, "Carbon keeps this part of OpenMotion switched off.");
    }
    let editor = match ensure_editor(id).await {
        Ok(editor) => editor,
        Err(e) => return plain(StatusCode::SERVICE_UNAVAILABLE, &e),
    };
    let Ok(uri) = path.parse() else { return plain(StatusCode::BAD_REQUEST, "") };
    *req.uri_mut() = uri;
    let bridged = path.split('?').next() == Some(BRIDGE);
    let loopback = format!("127.0.0.1:{}", editor.port);
    let writes = !matches!(*req.method(), hyper::Method::GET | hyper::Method::HEAD);
    let headers = req.headers_mut();
    for name in [AUTHORIZATION, COOKIE, ORIGIN, REFERER] {
        headers.remove(name);
    }
    let fetch_meta: Vec<_> = headers.keys().filter(|k| k.as_str().starts_with("sec-fetch-")).cloned().collect();
    for name in fetch_meta {
        headers.remove(name);
    }
    headers.insert(HOST, HeaderValue::from_str(&loopback).expect("ascii"));
    // OpenMotion accepts a write only from its own page's origin, which is
    // what this request is once Carbon has checked the token.
    if writes {
        headers.insert(ORIGIN, HeaderValue::from_str(&format!("http://{loopback}")).expect("ascii"));
    }
    // Bridge calls are small JSON and read whole to be checked; everything
    // else, uploads and media included, streams.
    let req: Request<Body> = if bridged {
        let (parts, body) = req.into_parts();
        let Ok(bytes) = http_body_util::Limited::new(body, 9 << 20).collect().await.map(|c| c.to_bytes()) else {
            return plain(StatusCode::PAYLOAD_TOO_LARGE, "");
        };
        if !bridge_call_allowed(id, &bytes) {
            return plain(StatusCode::FORBIDDEN, "Carbon keeps this OpenMotion tool switched off.");
        }
        Request::from_parts(parts, Full::new(bytes).map_err(|never| match never {}).boxed())
    } else {
        req.map(|body| body.boxed())
    };
    let upstream = match TcpStream::connect(("127.0.0.1", editor.port)).await {
        Ok(upstream) => upstream,
        Err(e) => return plain(StatusCode::BAD_GATEWAY, &e.to_string()),
    };
    let Ok((mut sender, conn)) = hyper::client::conn::http1::handshake(TokioIo::new(upstream)).await else {
        return plain(StatusCode::BAD_GATEWAY, "");
    };
    tokio::spawn(conn);
    let res = match sender.send_request(req).await {
        Ok(res) => res,
        Err(e) => return plain(StatusCode::BAD_GATEWAY, &e.to_string()),
    };
    let html = res.headers().get(CONTENT_TYPE).and_then(|v| v.to_str().ok()).is_some_and(|t| t.starts_with("text/html"));
    let mut res = res.map(|body| body.boxed());
    if html {
        res.headers_mut().insert("content-security-policy", HeaderValue::from_static(CSP));
    }
    res.headers_mut().insert("x-content-type-options", HeaderValue::from_static("nosniff"));
    res
}

#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "events.ts")]
pub struct VideoExport {
    pub job_id: String,
    /// OpenMotion's own: pending, running, cancelling, cancelled, completed, failed.
    pub state: String,
    pub stage: Option<String>,
    pub error: Option<String>,
    /// The finished MP4, kept beside the video and never in place of the original.
    pub path: Option<String>,
    pub created: Option<String>,
}

fn export_of(job: &Value) -> VideoExport {
    let text = |key: &str| job[key].as_str().map(str::to_string);
    VideoExport {
        job_id: text("id").unwrap_or_default(),
        state: text("state").unwrap_or_else(|| "pending".into()),
        stage: text("stage"),
        error: text("error"),
        path: None,
        created: None,
    }
}

/// A stdio MCP configuration for an agent running on the video's owning server.
pub async fn video_agent_config(id: String) -> Result<Value, String> {
    let _editor = ensure_editor(&id).await?;
    let adapter = runtime_root().await?.join("carbon-video-agent.mjs");
    store::write_atomic(&adapter, include_bytes!("agent.mjs")).await.map_err(|e| e.to_string())?;
    let node = node().await?;
    Ok(json!({ "mcpServers": { "openmotion": {
        "command": node.bin,
        "args": ["--experimental-strip-types", adapter, id],
        "env": {
            "MOTION_DATA_DIR": studio_dir(&video_dir(&id).await?),
            "OPENMOTION_TELEMETRY": "0",
            "DO_NOT_TRACK": "1"
        }
    } } }))
}

/// Create only the export directories. A concurrent delete must never recreate the project itself.
async fn register_export(project: &Path, job_id: &str) -> std::io::Result<()> {
    let exports = project.join("exports");
    for path in [&exports, &exports.join(job_id)] {
        match tokio::fs::create_dir(path).await {
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists && path.is_dir() => {}
            result => result?,
        }
    }
    Ok(())
}

/// Renders the saved timeline to a new MP4 with OpenMotion's own renderer.
/// Answers once the render is queued; `video_export_status` follows it.
pub async fn export_space_video(id: String) -> Result<VideoExport, String> {
    let editor = ensure_editor(&id).await?;
    let project = tool(&editor, "openmotion_get_project", json!({})).await?;
    let revision = project["revision"].as_str().ok_or("OpenMotion did not report the project's revision")?;
    let queued = tool(&editor, "openmotion_request_export", json!({ "expectedRevision": revision })).await?;
    let job = export_of(&queued["job"]);
    super::valid_id(&job.job_id)?;
    register_export(&video_dir(&id).await?, &job.job_id).await.map_err(|e| e.to_string())?;
    let pending = job.job_id.clone();
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_secs(2)).await;
            match video_export_status(id.clone(), pending.clone()).await {
                Ok(job) if matches!(job.state.as_str(), "pending" | "running" | "rendering") => continue,
                _ => break,
            }
        }
    });
    Ok(job)
}

/// How a render is going; a finished one is copied into the video's
/// `exports/`, named for the video, once.
pub async fn video_export_status(id: String, job_id: String) -> Result<VideoExport, String> {
    uuid::Uuid::parse_str(&job_id).map_err(|_| "not an export id")?;
    let dir = video_dir(&id).await?;
    if let Some(done) = kept_export(&dir, &job_id).await {
        return Ok(done);
    }
    let editor = ensure_editor(&id).await?;
    let latest = tool(&editor, "openmotion_get_export", json!({ "jobId": job_id })).await?;
    let mut export = export_of(&latest["job"]);
    if export.job_id != job_id {
        return Err("OpenMotion returned a different export.".into());
    }
    if export.state == "completed" {
        let rendered = latest["path"].as_str().ok_or("OpenMotion finished without a file")?;
        let source = tokio::fs::canonicalize(rendered).await.map_err(|e| e.to_string())?;
        let root = tokio::fs::canonicalize(&dir).await.map_err(|e| e.to_string())?;
        if source.parent() != Some(studio_dir(&root).join("exports").join(&job_id).as_path())
            || source.extension().is_none_or(|ext| ext != "mp4") {
            return Err("OpenMotion returned a file outside this export.".into());
        }
        let video = read_space_video(id).await?;
        let kept = dir.join("exports").join(&job_id);
        let name = format!("{}.mp4", export_name(&video.title));
        let partial = kept.join(format!(".{}.partial", uuid::Uuid::new_v4()));
        tokio::fs::copy(source, &partial).await.map_err(|e| e.to_string())?;
        tokio::fs::rename(&partial, kept.join(&name)).await.map_err(|e| e.to_string())?;
        return kept_export(&dir, &job_id).await.ok_or_else(|| "The export could not be kept.".into());
    }
    export.path = None;
    Ok(export)
}

fn export_name(title: &str) -> String {
    let clean: String = title.chars().map(|c| if c.is_alphanumeric() || c == ' ' || c == '-' { c } else { '-' }).collect();
    let clean = clean.trim();
    if clean.is_empty() { "Video".into() } else { clean.chars().take(80).collect() }
}

async fn kept_export(dir: &Path, job_id: &str) -> Option<VideoExport> {
    let kept = dir.join("exports").join(job_id);
    let mut entries = tokio::fs::read_dir(&kept).await.ok()?;
    while let Ok(Some(entry)) = entries.next_entry().await {
        let path = entry.path();
        if path.extension().is_some_and(|e| e == "mp4") && !entry.file_name().to_string_lossy().starts_with('.') {
            let created = entry.metadata().await.ok()?.modified().ok().map(stamp);
            return Some(VideoExport {
                job_id: job_id.to_string(),
                state: "completed".into(),
                stage: None,
                error: None,
                path: Some(path.to_string_lossy().into_owned()),
                created,
            });
        }
    }
    None
}

/// Every finished export of a video, newest first.
pub async fn list_video_exports(id: String) -> Result<Vec<VideoExport>, String> {
    let dir = video_dir(&id).await?;
    let mut found = Vec::new();
    if let Ok(mut entries) = tokio::fs::read_dir(dir.join("exports")).await {
        while let Ok(Some(entry)) = entries.next_entry().await {
            let job = entry.file_name().to_string_lossy().into_owned();
            if super::valid_id(&job).is_ok() {
                found.push(video_export_status(id.clone(), job).await?);
            }
        }
    }
    found.sort_by(|a, b| b.created.cmp(&a.created));
    Ok(found)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn an_export_cannot_recreate_a_deleted_video() {
        let project = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        assert_eq!(register_export(&project, "job").await.unwrap_err().kind(), std::io::ErrorKind::NotFound);
        assert!(!project.exists());
    }

    #[test]
    fn embedded_routes_are_scoped_by_project_method_and_operation() {
        use hyper::Method;
        assert!(allowed("x", &Method::GET, "/editor-assets/index-abc.js"));
        assert!(allowed("x", &Method::PUT, "/api/projects/x/files/index.html"));
        assert!(!allowed("x", &Method::PUT, "/api/projects/y/files/index.html"));
        assert!(!allowed("x", &Method::GET, "/editor-api/tools/call"));
        assert!(!allowed("x", &Method::POST, "/motion-api/settings/agents"));
        assert!(!allowed("x", &Method::GET, "/editor-assets/%2e%2e"));
        let call = |name, action, operation| json!({"name": name, "arguments": {
            "projectId": "x", "action": action, "operation": operation
        }}).to_string();
        assert!(bridge_call_allowed("x", call("openmotion_manage_project", "comments", "list").as_bytes()));
        assert!(!bridge_call_allowed("y", call("openmotion_manage_project", "comments", "list").as_bytes()));
        assert!(!bridge_call_allowed("x", call("openmotion_assets_use", "generate", "submit").as_bytes()));
    }

    #[test]
    fn the_route_is_recognised_by_its_target_alone() {
        assert!(is_route("GET /studio/abc/ HTTP/1.1"));
        assert!(is_route("POST /studio/abc/api/x HTTP/1.1"));
        assert!(!is_route("GET /file?path=/studio/ HTTP/1.1"));
        assert!(!is_route("GET / HTTP/1.1"));
    }

    #[test]
    fn opening_alone_is_not_an_edit() {
        let seeded = r#"<div id="main" data-start="0"><video id="recording" data-start="0"></video></div>"#;
        let opened = r#"<div data-hf-id="hf-1" id="main" data-start="0"><video data-hf-id="hf-2" id="recording" data-start="0"></video></div>"#;
        let trimmed = r#"<div data-hf-id="hf-1" id="main" data-start="0"><video data-hf-id="hf-2" id="recording" data-start="2"></video></div>"#;
        assert_eq!(without_ids(opened), without_ids(seeded));
        assert_ne!(without_ids(trimmed), without_ids(seeded));
    }

    #[test]
    fn the_seed_is_one_clip_the_size_of_the_recording() {
        let video = SpaceVideo {
            id: uuid::Uuid::new_v4().to_string(),
            title: "Flow <one>".into(),
            created: String::new(),
            duration_ms: 11_712,
            width: 2880,
            height: 1800,
            size: 1,
            sha256: String::new(),
            source_session_id: None,
            source_title: String::new(),
            recording: String::new(),
            original: String::new(),
            edited: None,
        };
        let html = seed_html(&video);
        assert_eq!(html.matches("class=\"clip\"").count(), 1);
        assert!(html.contains(r#"data-duration="11.712" data-width="2880" data-height="1800""#));
        assert!(html.contains("<title>Flow &lt;one></title>"));
    }

    #[test]
    fn a_registry_must_name_loopback() {
        assert!(parse_editor(br#"{"endpoint":"http://127.0.0.1:4100/","token":"t"}"#).is_some());
        assert!(parse_editor(br#"{"endpoint":"http://example.com:4100/","token":"t"}"#).is_none());
        assert!(parse_editor(br#"{"endpoint":"http://127.0.0.1/","token":"t"}"#).is_none());
    }
}
