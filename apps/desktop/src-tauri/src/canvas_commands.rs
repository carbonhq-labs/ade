use anyhow::{anyhow, ensure, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use carbon_proto::canvas::{
    CanvasCommand as Cmd, CanvasRequest, CommentAction, EffectAction, LayerAction, TokenAction,
};
use rquickjs::{CatchResultExt, Function};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::{HashMap, VecDeque},
    path::PathBuf,
    sync::{Arc, LazyLock, Weak},
    time::{Duration, Instant},
};
use tokio::sync::{watch, Mutex, OwnedMutexGuard};

use crate::{
    canvas_library::{self as library, revision, Action},
    session_canvases::{self, CanvasActivity, CanvasLink},
    sink::Sink,
};

#[path = "canvas_fonts.rs"]
mod fonts;

type CanvasKey = (String, String, String);

struct Edit {
    key: CanvasKey,
    before: String,
    after: String,
    undone: bool,
}

static HISTORY: Mutex<VecDeque<Edit>> = Mutex::const_new(VecDeque::new());

/// Serialize commands on one document while other canvases render or decode media.
async fn lock_document(key: &CanvasKey) -> OwnedMutexGuard<()> {
    static WRITERS: LazyLock<Mutex<HashMap<CanvasKey, Weak<Mutex<()>>>>> =
        LazyLock::new(Default::default);
    let writer = {
        let mut writers = WRITERS.lock().await;
        writers.retain(|_, writer| writer.strong_count() > 0);
        writers.get(key).and_then(Weak::upgrade).unwrap_or_else(|| {
            let writer = Arc::new(Mutex::new(()));
            writers.insert(key.clone(), Arc::downgrade(&writer));
            writer
        })
    };
    writer.lock_owned().await
}

#[derive(Deserialize)]
struct Outcome {
    data: Value,
    content: Option<String>,
}

const AGENT: &str = include_str!("canvas_agent.generated.js");

fn needs_renderer(command: &Cmd) -> bool {
    match command {
        Cmd::Screenshot { .. }
        | Cmd::Export { .. }
        | Cmd::ExportSvg(_)
        | Cmd::Styles { .. }
        | Cmd::ExportJsx { .. }
        | Cmd::Effect(EffectAction::Opacity { .. }) => true,
        Cmd::Layer(a) => {
            matches!(
                a,
                LayerAction::Html { .. }
                    | LayerAction::Measure { .. }
                    | LayerAction::Gap { .. }
                    | LayerAction::Padding { .. }
                    | LayerAction::Radius { .. }
                    | LayerAction::Media { .. }
                    | LayerAction::Align { .. }
                    | LayerAction::ReplaceColor { .. }
                    | LayerAction::Colors { .. }
                    | LayerAction::ColorOpacity { .. }
            ) || matches!(a, LayerAction::Sizing { mode, .. } if mode == "fixed")
                || matches!(a, LayerAction::Flow { mode, .. } if mode == "free")
        }
        _ => false,
    }
}

async fn execute(mut raw: String, req: &CanvasRequest, mut input: String) -> Result<(String, Outcome)> {
    let duplicate = match &req.command {
        Cmd::Layer(LayerAction::Duplicate { count, .. }) => Some(*count as usize),
        _ => None,
    };
    if !needs_renderer(&req.command)
        && duplicate.is_none_or(|n| raw.len().saturating_mul(n + 1) < 1 << 20)
    {
        let command = req.command.clone();
        let source = std::mem::take(&mut input);
        let (original, output) = tokio::task::spawn_blocking(move || -> Result<_> {
            let output = evaluate(&raw, &command, &source)?;
            Ok((raw, output))
        })
        .await??;
        // Below 1 MiB even the escaped two-copy save fits a frame. Larger copies need the editor’s size check.
        if duplicate.is_none() || output.content.as_ref().is_some_and(|s| s.len() < 1 << 20) {
            return Ok((original, output));
        }
        raw = original;
    }
    #[cfg(any(feature = "serve", feature = "desktop"))]
    {
        let size = req.viewport.unwrap_or([1440, 900]);
        let board = req.board_size.unwrap_or(size);
        ensure!(
            size.iter()
                .chain(board.iter())
                .all(|n| (1..=16384).contains(n)),
            "Invalid board dimensions"
        );
        let location = json!({"projectPath": req.project, "folder": req.folder, "name": req.canvas, "archived": false});
        let args = json!([
            raw,
            serde_json::to_string(&req.command)?,
            input,
            board,
            location,
            req.board_font
        ]);
        let capture = match &req.command {
            Cmd::Screenshot { scale, .. } => {
                ensure!((1..=2).contains(scale), "Choose screenshot scale 1 or 2");
                Some("png")
            }
            Cmd::Export { format, scale, layers, page, .. } => {
                ensure!(matches!(format.as_str(), "png" | "pdf"), "Choose PNG or PDF");
                ensure!(scale.is_finite() && *scale > 0.0, "Invalid scale");
                ensure!(page.is_some() == layers.is_empty(), "Choose layers or a page");
                Some(format.as_str())
            }
            _ => None,
        };
        let output = crate::headless::render_canvas(AGENT, args, size, capture)
            .await
            .map_err(anyhow::Error::msg)?;
        Ok((raw, serde_json::from_str(&output)?))
    }
    #[cfg(not(any(feature = "serve", feature = "desktop")))]
    anyhow::bail!("Canvas command requires a server with headless rendering")
}

/// Sucrase recurses once per JSX and expression nesting level, and each JS call costs QuickJS
/// kilobytes of native stack, so a modest React layer overflowed a pool thread's default.
const EVAL_STACK: usize = 64 << 20;

/// Run the same document validator, layer defaults and token resolver as the editor.
fn evaluate(raw: &str, command: &Cmd, input: &str) -> Result<Outcome> {
    std::thread::scope(|scope| {
        std::thread::Builder::new()
            .name("canvas-quickjs".into())
            .stack_size(EVAL_STACK)
            .spawn_scoped(scope, || evaluate_here(raw, command, input))?
            .join()
            .map_err(|_| anyhow!("Canvas command crashed"))?
    })
}

fn evaluate_here(raw: &str, command: &Cmd, input: &str) -> Result<Outcome> {
    let runtime = rquickjs::Runtime::new()?;
    runtime.set_memory_limit(256 << 20);
    // Headroom below the thread's real stack, so QuickJS reports the overflow before the OS does.
    runtime.set_max_stack_size(EVAL_STACK - (8 << 20));
    let deadline = Instant::now() + Duration::from_secs(10);
    runtime.set_interrupt_handler(Some(Box::new(move || Instant::now() > deadline)));
    let context = rquickjs::Context::full(&runtime)?;
    let command = serde_json::to_string(command)?;
    let output = context.with(|ctx| {
        let run = || -> rquickjs::Result<String> {
            let crypto = rquickjs::Object::new(ctx.clone())?;
            crypto.set(
                "randomUUID",
                Function::new(ctx.clone(), || uuid::Uuid::new_v4().to_string())?,
            )?;
            ctx.globals().set("crypto", crypto)?;
            ctx.globals().set(
                "parseCanvasYaml",
                Function::new(ctx.clone(), |source: String| {
                    serde_yaml_ng::from_str::<Value>(&source)
                        .map(|v| v.to_string())
                        .map_err(|e| {
                            rquickjs::Error::new_from_js_message("YAML", "tokens", e.to_string())
                        })
                })?,
            )?;
            ctx.eval::<(), _>(AGENT.as_bytes())?;
            ctx.globals()
                .get::<_, rquickjs::Object>("CanvasAgent")?
                .get::<_, Function>("run")?
                .call((raw, command.as_str(), input))
        };
        run().catch(&ctx).map_err(|e| anyhow!("{e}"))
    })?;
    Ok(serde_json::from_str(&output)?)
}

async fn asset(project: String, path: &str) -> Result<PathBuf> {
    // Canonical like `resolved`, or a project path without Windows' `\\?\` never prefixes it.
    let root = tokio::fs::canonicalize(library::document_root(project).await?).await?;
    let resolved = tokio::fs::canonicalize(root.join(path)).await?;
    ensure!(
        resolved.starts_with(&root) && resolved.is_file(),
        "Choose a file in the attached project"
    );
    Ok(resolved)
}

#[path = "canvas_figma.rs"]
mod figma;

async fn source(req: &CanvasRequest) -> Result<String> {
    #[cfg(any(feature = "desktop", feature = "serve"))]
    if needs_renderer(&req.command) {
        crate::headless::prepare_canvas_renderer()
            .await
            .map_err(anyhow::Error::msg)?;
    }
    match &req.command {
        Cmd::Comment(_) => Ok(req.session_id.clone().unwrap_or_else(|| "user".into())),
        Cmd::ImportFigma { url, .. } => figma::source(url).await,
        Cmd::Token(TokenAction::Import {
            path,
            source_project,
        }) => {
            let path = asset(
                source_project.as_ref().unwrap_or(&req.project).clone(),
                path,
            )
            .await?;
            ensure!(
                path.metadata()?.len() <= 4 << 20,
                "Token file exceeds 4 MiB"
            );
            Ok(tokio::fs::read_to_string(path).await?)
        }
        Cmd::Layer(LayerAction::Media { path, .. }) => {
            let path = asset(req.project.clone(), path).await?;
            ensure!(
                path.metadata()?.len() <= 192 << 20,
                "Media exceeds the canvas document limit"
            );
            Ok(STANDARD.encode(tokio::fs::read(path).await?))
        }
        Cmd::Effect(EffectAction::Image { path, .. }) => {
            let path = asset(req.project.clone(), path).await?;
            let mime = crate::attachments::image_mime(&path)
                .context("Choose a PNG, JPEG, GIF or WebP image")?;
            ensure!(
                path.metadata()?.len() <= crate::attachments::MAX_IMAGE_BYTES,
                "Image exceeds 5 MiB"
            );
            Ok(format!(
                "data:{mime};base64,{}",
                STANDARD.encode(tokio::fs::read(path).await?)
            ))
        }
        _ => Ok(String::new()),
    }
}

fn name(req: &CanvasRequest) -> Result<String> {
    req.canvas
        .clone()
        .context("Specify the canvas with --canvas NAME")
}

fn changed(sink: &Sink, req: &CanvasRequest) -> Result<()> {
    sink.emit("canvas_changed", req)
}

async fn commit(
    history: &mut VecDeque<Edit>,
    key: &CanvasKey,
    raw: String,
    content: String,
) -> Result<()> {
    library::save(
        key.0.clone(),
        key.1.clone(),
        key.2.clone(),
        raw.clone(),
        content.clone(),
        false,
    )
    .await?;
    history.retain(|e| &e.key != key || !e.undone);
    history.push_back(Edit {
        key: key.clone(),
        before: raw,
        after: content,
        undone: false,
    });
    trim_history(history, 64 << 20);
    Ok(())
}

fn trim_history(history: &mut VecDeque<Edit>, budget: usize) {
    let mut bytes = history
        .iter()
        .map(|e| e.before.len() + e.after.len())
        .sum::<usize>();
    while history.len() > 1 && (history.len() > 80 || bytes > budget) {
        if let Some(e) = history.pop_front() {
            bytes -= e.before.len() + e.after.len();
        }
    }
}

/// The editor must finish its debounced save before the agent reads the file.
async fn flush_editor(req: &CanvasRequest) -> Result<()> {
    #[cfg(any(feature = "desktop", feature = "serve"))]
    if let Some(canvas) = &req.canvas {
        let args = json!({"project": req.project, "folder": req.folder, "canvas": canvas, "command": {"group": "flush"}});
        let reply = tokio::time::timeout(
            Duration::from_secs(3),
            crate::serve::host_call("canvas_view", args),
        )
        .await
        .context("Timed out waiting for the open canvas to save. Try again.")?;
        if let Some(reply) = reply {
            let receipt = reply.map_err(|err| {
                anyhow!(
                    "Could not flush the open canvas: {}",
                    err.as_str().unwrap_or("Canvas window request failed")
                )
            })?;
            check_flush_receipt(&receipt)?;
        }
    }
    Ok(())
}

#[cfg(any(feature = "desktop", feature = "serve"))]
fn check_flush_receipt(receipt: &Value) -> Result<()> {
    if receipt["open"].as_bool() == Some(true) {
        ensure!(
            receipt["conflict"].as_bool() != Some(true),
            "Resolve the canvas save conflict in the editor and try again."
        );
        if let Some(error) = receipt["error"].as_str() {
            anyhow::bail!("Could not flush the open canvas: {error}");
        }
    }
    match (receipt["open"].as_bool(), receipt["status"].as_str()) {
        (Some(false), _) | (Some(true), Some("saved" | "clean")) => Ok(()),
        _ => anyhow::bail!("The canvas editor did not confirm its changes were saved."),
    }
}

async fn document(req: CanvasRequest, sink: &Sink) -> Result<Value> {
    flush_editor(&req).await?;
    let key = (req.project.clone(), req.folder.clone(), name(&req)?);
    let input = source(&req).await?;
    let _writer = lock_document(&key).await;
    let raw = library::read(key.0.clone(), key.1.clone(), key.2.clone(), false).await?;
    let current = revision(&raw);
    ensure!(
        req.revision.as_ref().is_none_or(|r| r == &current),
        "Canvas revision changed. Read it again."
    );
    let redo = matches!(req.command, Cmd::Redo);
    if redo || matches!(req.command, Cmd::Undo) {
        let mut history = HISTORY.lock().await;
        let entry = if redo {
            history.iter_mut().find(|e| e.key == key && e.undone)
        } else {
            history.iter_mut().rev().find(|e| e.key == key && !e.undone)
        }
        .context("No matching CLI edit in this server's undo history")?;
        let (expected, content) = if redo {
            (&entry.before, &entry.after)
        } else {
            (&entry.after, &entry.before)
        };
        ensure!(expected == &raw, "Canvas has changed since this edit");
        let revision = revision(content);
        library::save(key.0, key.1, key.2, raw, content.clone(), false).await?;
        entry.undone = !redo;
        changed(sink, &req)?;
        return Ok(json!({"revision": revision}));
    }

    let (raw, result) = execute(raw, &req, input).await?;
    let mut next = current;
    if let Some(content) = result.content.filter(|content| content != &raw) {
        next = revision(&content);
        let mut history = HISTORY.lock().await;
        commit(&mut history, &key, raw, content).await?;
        sink.emit(
            "canvas_changed",
            json!({"project": key.0, "folder": key.1, "canvas": key.2}),
        )?;
    }
    Ok(json!({"revision": next, "data": result.data}))
}

struct Draft {
    base: String,
    content: String,
}

struct PreviewSlot {
    owner: String,
    sink: Sink,
    writer: Mutex<()>,
    draft: watch::Sender<Option<Arc<Draft>>>,
}

static DRAFTS: LazyLock<Mutex<HashMap<CanvasKey, Arc<PreviewSlot>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

async fn remove_slot(key: &CanvasKey, slot: &Arc<PreviewSlot>) {
    let mut drafts = DRAFTS.lock().await;
    if drafts
        .get(key)
        .is_some_and(|current| Arc::ptr_eq(current, slot))
    {
        drafts.remove(key);
    }
}

fn preview_changed(key: &CanvasKey, sink: &Sink) -> Result<()> {
    sink.emit(
        "canvas_preview_changed",
        json!({"project": key.0, "folder": key.1, "canvas": key.2}),
    )
}

/// Render the editor snapshot so pending edits are included without saving the canvas.
#[cfg(any(feature = "desktop", feature = "serve"))]
pub(crate) async fn render_selection(
    content: String, gzip: bool, layer: String, format: String,
    viewport: [u16; 2], board_size: [u16; 2], board_font: String,
) -> Result<String> {
    ensure!(matches!(format.as_str(), "png" | "pdf"), "Choose PNG or PDF");
    let request = CanvasRequest {
        session_id: None, project: String::new(), folder: String::new(), canvas: None,
        revision: None, viewport: Some(viewport), board_size: Some(board_size), board_font: Some(board_font),
        command: Cmd::Export { layers: vec![layer], page: None, format, scale: 1.0, out: String::new() },
    };
    let raw = if gzip {
        tokio::task::spawn_blocking(move || library::decode_gzip(&content)).await??
    } else {
        content
    };
    let input = source(&request).await?;
    let (_, mut result) = execute(raw, &request, input).await?;
    serde_json::from_value(result.data["bytes"].take()).context("Missing canvas export")
}

/// Return a matching saved revision and preview together, including on reconnect.
/// A preview comes with `owner`, the session drafting it, so the editor can name the agent.
#[cfg(any(feature = "desktop", feature = "serve"))]
pub(crate) async fn editor_document(
    project: String,
    folder: String,
    name: String,
    archived: bool,
    include_preview: bool,
    gzip: bool,
) -> Result<Value, crate::Fail> {
    let key = (project, folder, name);
    let raw = library::read(key.0.clone(), key.1.clone(), key.2.clone(), archived).await?;
    let slot = if include_preview && !archived {
        DRAFTS.lock().await.get(&key).cloned()
    } else {
        None
    };
    encode_editor_document(raw, slot.as_deref(), gzip).await
}

/// Only name an owner when its preview still matches the saved revision.
#[cfg(any(feature = "desktop", feature = "serve"))]
async fn encode_editor_document(
    raw: String,
    slot: Option<&PreviewSlot>,
    gzip: bool,
) -> Result<Value, crate::Fail> {
    let preview = slot.and_then(|slot| {
        slot.draft
            .borrow()
            .as_ref()
            .filter(|draft| draft.base == raw)
            .map(|draft| (draft.content.clone(), &slot.owner))
    });
    let content = library::encode_wire(raw, gzip).await?;
    if let Some((preview, owner)) = preview {
        return Ok(json!({
            "content": content,
            "preview": library::encode_wire(preview, gzip).await?,
            "owner": owner,
        }));
    }
    Ok(Value::String(content))
}

/// A stopped or finished turn can no longer save its outstanding preview.
pub(crate) async fn retire_previews(owner: &str) {
    let owned: Vec<_> = DRAFTS
        .lock()
        .await
        .iter()
        .filter(|(_, slot)| slot.owner == owner)
        .map(|(key, slot)| (key.clone(), slot.clone()))
        .collect();
    for (key, slot) in owned {
        let _writer = slot.writer.lock().await;
        remove_slot(&key, &slot).await;
        if slot.draft.send_replace(None).is_some() {
            let _ = preview_changed(&key, &slot.sink);
        }
    }
}

async fn preview(
    mut req: CanvasRequest,
    owner: &str,
    action: carbon_proto::canvas::PreviewAction,
    sink: &Sink,
) -> Result<Value> {
    use carbon_proto::canvas::PreviewAction::*;
    let key = (req.project.clone(), req.folder.clone(), name(&req)?);
    if DRAFTS.lock().await.get(&key).is_none() {
        flush_editor(&req).await?;
    }
    let slot = DRAFTS
        .lock()
        .await
        .entry(key.clone())
        .or_insert_with(|| {
            Arc::new(PreviewSlot {
                owner: owner.to_owned(),
                sink: sink.clone(),
                writer: Mutex::new(()),
                draft: watch::Sender::new(None),
            })
        })
        .clone();
    ensure!(
        slot.owner == owner,
        "Another agent is previewing this canvas"
    );
    let _writer = slot.writer.lock().await;
    ensure!(
        DRAFTS
            .lock()
            .await
            .get(&key)
            .is_some_and(|current| Arc::ptr_eq(current, &slot)),
        "Canvas preview ended. Read it again."
    );
    let result = async {
        if matches!(action, Cancel) {
            if slot.draft.send_replace(None).is_some() {
                preview_changed(&key, sink)?;
            }
            return Ok(json!({"cancelled": true}));
        }

        let current_draft = slot.draft.borrow().clone();
        let draft = current_draft.as_deref();
        let saved = library::read(key.0.clone(), key.1.clone(), key.2.clone(), false).await?;
        ensure!(
            draft.is_none_or(|d| d.base == saved),
            "Canvas changed during preview. Cancel the preview and read it again."
        );
        let raw = draft.map_or(&saved, |d| &d.content);
        let current = revision(raw);
        ensure!(
            req.revision.as_ref().is_none_or(|r| r == &current),
            "Canvas revision changed. Read it again."
        );
        req.command = match action {
            Save => {
                let draft = draft.context("No pending preview to save")?;
                let mut history = HISTORY.lock().await;
                ensure!(
                    DRAFTS
                        .lock()
                        .await
                        .get(&key)
                        .is_some_and(|current| Arc::ptr_eq(current, &slot)),
                    "Canvas preview ended. Read it again."
                );
                commit(&mut history, &key, saved, draft.content.clone()).await?;
                slot.draft.send_replace(None);
                sink.emit(
                    "canvas_changed",
                    json!({"project": key.0, "folder": key.1, "canvas": key.2}),
                )?;
                return Ok(json!({"revision": current}));
            }
            ImportSvg(a) => Cmd::ImportSvg(a),
            Screenshot { id, scale, out } => Cmd::Screenshot { id, scale, out },
            ExportSvg(a) => Cmd::ExportSvg(a),
            Read => Cmd::Read,
            Layer(action) => Cmd::Layer(action),
            Effect(action) => Cmd::Effect(action),
            Cancel => unreachable!(),
        };
        let input = source(&req).await?;
        let (_, result) = execute(raw.clone(), &req, input).await?;
        let mut next = current;
        if let Some(content) = result.content {
            next = revision(&content);
            let slots = DRAFTS.lock().await;
            ensure!(
                slots
                    .get(&key)
                    .is_some_and(|current| Arc::ptr_eq(current, &slot)),
                "Canvas preview ended. Read it again."
            );
            slot.draft.send_replace(Some(Arc::new(Draft {
                base: saved,
                content,
            })));
            drop(slots);
            preview_changed(&key, sink)?;
        }
        Ok(json!({"revision": next, "data": result.data}))
    }
    .await;
    if slot.draft.borrow().is_none() {
        remove_slot(&key, &slot).await;
    }
    result
}

/// Retire a draft when its backing file moves, even if a new canvas later reuses that name.
pub(crate) async fn change_library(
    project: String,
    action: Action,
    sink: &Sink,
) -> Result<String, crate::Fail> {
    let key = match &action {
        Action::Move {
            folder,
            name,
            destination,
        } if folder != destination => Some((project.clone(), folder.clone(), name.clone())),
        Action::Rename { folder, name, to } if name != to.trim() => {
            Some((project.clone(), folder.clone(), name.clone()))
        }
        Action::Archive { folder, name } | Action::Restore { folder, name } => {
            Some((project.clone(), folder.clone(), name.clone()))
        }
        _ => None,
    };
    let Some(key) = key else {
        return library::change(project, action).await;
    };
    let _writer = lock_document(&key).await;
    let mut history = HISTORY.lock().await;
    let old = crate::session_canvases::CanvasLink {
        project: key.0.clone(),
        folder: key.1.clone(),
        name: key.2.clone(),
        archived: matches!(action, Action::Restore { .. }),
    };
    let mut new = old.clone();
    match &action {
        Action::Move { destination, .. } => new.folder.clone_from(destination),
        Action::Rename { to, .. } => new.name = to.trim().to_owned(),
        Action::Archive { .. } => new.archived = true,
        Action::Restore { .. } => new.archived = false,
        _ => unreachable!(),
    }
    let result = library::change(project, action).await?;
    match crate::store::relocate_linked_canvases(|link| (*link == old).then(|| new.clone())).await {
        Ok(items) => {
            for item in items {
                let _ = sink.emit(crate::orchestration::SESSION_CHANGED, &item);
            }
        }
        Err(err) => eprintln!("[move session canvas link] {err}"),
    }
    history.retain(|edit| edit.key != key);
    let slot = DRAFTS.lock().await.remove(&key);
    drop(history);
    if let Some(slot) = slot {
        if slot.draft.send_replace(None).is_some() {
            preview_changed(&key, &slot.sink)?;
        }
    }
    Ok(result)
}

/// Update canvas identities before telling windows to refresh the library.
pub(crate) async fn remove_folder(
    project: String,
    folder: String,
    sink: &Sink,
) -> Result<(), crate::Fail> {
    let mut history = HISTORY.lock().await;
    let mut drafts = DRAFTS.lock().await;
    let removal = library::remove_folder(project.clone(), folder.clone()).await?;
    let destinations: HashMap<_, _> = removal
        .canvases
        .iter()
        .map(|canvas| {
            (
                (canvas.from.folder.as_str(), canvas.from.name.as_str()),
                &canvas.to,
            )
        })
        .collect();
    let moved = |key: &CanvasKey| {
        key.0 == project && destinations.contains_key(&(key.1.as_str(), key.2.as_str()))
    };
    history.retain(|edit| !moved(&edit.key));
    drafts.retain(|key, slot| {
        if !moved(key) {
            return true;
        }
        if slot.draft.send_replace(None).is_some() {
            let _ = preview_changed(key, &slot.sink);
        }
        false
    });
    drop(drafts);
    match crate::store::relocate_linked_canvases(|link| {
        if link.project != project || link.archived {
            return None;
        }
        let to = destinations.get(&(link.folder.as_str(), link.name.as_str()))?;
        Some(CanvasLink {
            folder: to.folder.clone(),
            name: to.name.clone(),
            ..link.clone()
        })
    })
    .await
    {
        Ok(items) => {
            for item in items {
                let _ = sink.emit(crate::orchestration::SESSION_CHANGED, &item);
            }
        }
        Err(err) => eprintln!("[move session canvas links] {err}"),
    }
    let _ = sink.emit(
        "canvas_folder_removed",
        json!({ "project": project, "folder": folder, "removal": removal }),
    );
    // The next move must see the links and notify windows after this move.
    drop(history);
    Ok(())
}

/// Dispatch library and document work on the machine that owns the attached checkout.
pub(crate) async fn request(req: CanvasRequest, sink: &Sink) -> Result<Value> {
    let owner = req.session_id.clone();
    let project = req.project.clone();
    let folder = req.folder.clone();
    let target = match &req.command {
        Cmd::Fonts { used: false, .. }
        | Cmd::Projects
        | Cmd::ConnectFigma
        | Cmd::Attach
        | Cmd::List { .. }
        | Cmd::Search { .. }
        | Cmd::Folder { .. }
        | Cmd::Archive
        | Cmd::Move { .. }
        | Cmd::Rename { .. }
        | Cmd::Chat(_)
        | Cmd::Generate { .. }
        | Cmd::View(_)
        | Cmd::Comment(CommentAction::Send { .. }) => None,
        _ => req.canvas.as_ref().map(|name| CanvasLink {
            project: project.clone(),
            folder: folder.clone(),
            name: name.clone(),
            archived: false,
        }),
    };
    let create = matches!(req.command, Cmd::Create);
    let value = {
        let _activity = owner
            .as_ref()
            .and(target.as_ref())
            .map(|file| CanvasActivity::start(file, sink));
        dispatch(req, sink).await?
    };
    if let Some(owner) = owner {
        let link = if create {
            value["name"].as_str().map(|name| CanvasLink {
                project,
                folder,
                name: name.to_owned(),
                archived: false,
            })
        } else {
            target
        };
        if let Some(link) = link {
            session_canvases::record(&owner, link.clone(), sink).await;
            // A new board opens beside the conversation that made it, never in Design.
            if create {
                let _ = sink.emit(
                    "session_canvas_created",
                    &json!({"sessionId": owner, "canvas": link}),
                );
            }
        }
    }
    Ok(value)
}

/// Host envelopes are internal; generation must report a real submission or completed save.
fn window_reply(
    mut reply: Value,
    generation: bool,
) -> Result<(Value, Option<crate::session_canvases::CanvasLink>)> {
    let used = reply.get("usedCanvas").cloned();
    let result = reply
        .get_mut("canvasResult")
        .map(Value::take)
        .unwrap_or(reply);
    if generation {
        let submitted = result["status"] == "submitted"
            && result["submitted"] == true
            && result["saved"] == false
            && ["sessionId", "jobId"]
                .iter()
                .any(|key| result[*key].as_str().is_some_and(|id| !id.is_empty()));
        let saved = result["status"] == "saved"
            && result["saved"] == true
            && result["submitted"] != true
            && result["path"].as_str().is_some_and(|path| !path.is_empty());
        ensure!(submitted || saved, "Canvas window returned no explicit generation receipt. Update the Carbon desktop app and inspect the conversation before retrying.");
    }
    let used = used
        .map(serde_json::from_value)
        .transpose()
        .context("Canvas window returned an invalid canvas location. Update the Carbon desktop app")?;
    Ok((result, used))
}

async fn dispatch(req: CanvasRequest, sink: &Sink) -> Result<Value> {
    use Cmd::*;
    if let Preview { session, action } = &req.command {
        let owner = session
            .clone()
            .context("Run preview from a Carbon session or pass preview --session ID")?;
        ensure!(!owner.is_empty(), "A preview needs a session");
        let action = action.clone();
        return preview(req, &owner, action, sink).await;
    }
    if req.revision.is_some() {
        ensure!(
            matches!(
                &req.command,
                Read | Fonts { used: true, .. } | ImportFigma { .. } | ImportSvg(_)
                    | Screenshot { .. }
                    | Export { .. }
                    | ExportSvg(_)
                    | Styles { .. }
                    | ExportJsx { .. }
                    | FillImage { .. }
                    | Page(_)
                    | Layer(_)
                    | Effect(_)
                    | Token(_)
                    | Stroke(_)
                    | Undo
                    | Redo
                    | Comment(
                        CommentAction::List { .. }
                            | CommentAction::Show { .. }
                            | CommentAction::Reply { .. }
                            | CommentAction::Resolve { .. }
                            | CommentAction::Reopen { .. }
                            | CommentAction::Add { .. }
                            | CommentAction::Edit { .. }
                            | CommentAction::Remove { .. }
                    )
            ),
            "--revision applies to document commands"
        );
    }
    match &req.command {
        Fonts { families, used } => {
            ensure!(*used == families.is_empty(), "Choose font families or --used");
            if !used {
                return fonts::lookup(families).await;
            }
        }
        ConnectFigma => {
            use carbon_proto::{SecretField, SecretRequest, SecretTarget};
            return crate::secrets::request(
                SecretRequest::Create {
                    session_id: req
                        .session_id
                        .context("Run connect-figma in a Carbon session")?,
                    purpose:
                        "Save a Figma personal access token for importing frames on this server."
                            .into(),
                    fields: vec![SecretField {
                        name: "FIGMA_TOKEN".into(),
                        label: "Figma personal access token".into(),
                    }],
                    target: SecretTarget::FigmaCredential,
                },
                sink,
            )
            .await
            .map_err(anyhow::Error::msg);
        }
        Projects => {
            return Ok(serde_json::to_value(
                crate::projects::read_projects().await?,
            )?)
        }
        Attach => {
            let result = crate::projects::add_project(&req.project).await?;
            sink.emit("projects_changed", ())?;
            return Ok(serde_json::to_value(result)?);
        }
        StoreGenerated { page, image, layer, fill, .. } => {
            ensure!(req.revision.is_none(), "--revision is not supported for generated image placement");
            flush_editor(&req).await?;
            return place_generated_png(
                req.project.clone(), req.folder.clone(),
                req.canvas.clone().context("Choose a canvas with --canvas")?,
                page.clone(), image.clone().context("Provide generated PNG bytes using --file")?,
                layer.clone(), fill.clone(), sink,
            ).await;
        }
        Generate { .. } | View(_) | Chat(_) | Comment(CommentAction::Send { .. }) => {
            if let Generate {
                prompt,
                accept_plan_usage,
                ..
            } = &req.command
            {
                ensure!(*accept_plan_usage, "This starts a normal task with the selected agent, using its usual tools and permissions in this project, just as if you started it yourself. The agent's plan usage or connected provider charges apply. Retry with --accept-plan-usage only after disclosing this and an explicit user request.");
                ensure!(!prompt.trim().is_empty(), "Enter an image prompt");
            }
            #[cfg(any(feature = "desktop", feature = "serve"))]
            {
                let reply = crate::serve::host_call("canvas_view", serde_json::to_value(&req)?)
                    .await
                    .context(
                        "Open the Carbon desktop window on the target machine for this action",
                    )?
                    .map_err(|err| {
                        anyhow!("{}", err.as_str().unwrap_or("Canvas window request failed"))
                    })?;
                let (result, used) = window_reply(reply, matches!(req.command, Generate { .. }))?;
                if let (Some(id), Some(file)) = (&req.session_id, used) {
                    crate::session_canvases::record(id, file, sink).await;
                }
                return Ok(result);
            }
            #[cfg(not(any(feature = "desktop", feature = "serve")))]
            anyhow::bail!("Open the Carbon desktop window for this action");
        }
        List { archived } | Search { archived, .. } => {
            let query = match &req.command {
                Search { query, .. } => query.as_str(),
                _ => "",
            };
            let library = library::list(req.project.clone()).await?;
            return Ok(serde_json::to_value(library.matching(
                *archived,
                &req.folder,
                query,
            ))?);
        }
        _ => {}
    }
    let folder = req.folder.clone();
    let action = match &req.command {
        Create => Action::Create { folder },
        Folder { name } => Action::Folder {
            folder,
            name: name.clone(),
        },
        Move { destination } => Action::Move {
            folder,
            name: name(&req)?,
            destination: destination.clone(),
        },
        Rename { name: to } => Action::Rename {
            folder,
            name: name(&req)?,
            to: to.clone(),
        },
        Archive => Action::Archive {
            folder,
            name: name(&req)?,
        },
        Restore => Action::Restore {
            folder,
            name: name(&req)?,
        },
        _ => return document(req, sink).await,
    };
    let name = change_library(req.project.clone(), action, sink).await?;
    let mut req = req;
    // Listeners follow the name the library kept, which is trimmed.
    if let Rename { name: to } = &mut req.command {
        to.clone_from(&name);
    }
    changed(sink, &req)?;
    Ok(json!({"name": name}))
}

/// Acknowledge view commands after the main webview has handled them.
#[cfg(feature = "desktop")]
pub(crate) async fn window_request(request: Value) -> Result<Value, String> {
    use tauri::{Emitter, Listener};
    let app = crate::transcription::app().ok_or("The Carbon window is unavailable")?;
    let reply = format!("canvas-reply-{}", uuid::Uuid::new_v4());
    // The local server can connect before React has mounted the command listener.
    // Probe readiness without replaying a mutation or sending a chat message twice.
    let ready = format!("{reply}-ready");
    let (tx, mut rx) = tokio::sync::oneshot::channel();
    let probe = app.once(ready.clone(), move |_| {
        let _ = tx.send(());
    });
    let waiting = async {
        loop {
            app.emit_to("main", "canvas-command", json!({ "ready": ready }))
                .map_err(|e| e.to_string())?;
            match tokio::time::timeout(Duration::from_millis(150), &mut rx).await {
                Ok(answer) => return answer.map_err(|_| "Canvas window closed".to_owned()),
                Err(_) => continue,
            }
        }
    };
    let connected = tokio::time::timeout(Duration::from_secs(8), waiting).await;
    app.unlisten(probe);
    connected.map_err(|_| "Canvas window is not ready for commands")??;
    let (tx, rx) = tokio::sync::oneshot::channel();
    let listener = app.once(reply.clone(), move |event| {
        let _ = tx.send(serde_json::from_str::<Value>(event.payload()));
    });
    let answer = async {
        app.emit_to(
            "main",
            "canvas-command",
            json!({"reply": reply, "request": request}),
        )
        .map_err(|e| e.to_string())?;
        let result = tokio::time::timeout(Duration::from_secs(60), rx)
            .await
            .map_err(|_| {
                "Canvas did not acknowledge the command. Inspect its state before retrying."
            })?
            .map_err(|_| "Canvas closed before replying")?
            .map_err(|e| e.to_string())?;
        match result.get("error").and_then(Value::as_str) {
            Some(error) => Err(error.to_string()),
            None => Ok(result["data"].clone()),
        }
    }
    .await;
    app.unlisten(listener);
    answer
}

#[cfg(test)]
mod preview_tests {
    use super::*;
    use std::sync::{Arc, Mutex as StdMutex};

    #[tokio::test]
    async fn failed_agent_command_releases_its_canvas_activity() {
        let events = Arc::new(StdMutex::new(Vec::new()));
        let seen = events.clone();
        let sink = Sink::new(move |event, payload| {
            if event == "canvas_activity" {
                seen.lock().unwrap().push(payload);
            }
        });
        let mut req = CanvasRequest {
            session_id: Some("canvas-activity-test".into()),
            project: "missing-project".into(),
            folder: "Mobile".into(),
            canvas: Some("Checkout".into()),
            revision: None,
            viewport: None,
            board_size: None,
            board_font: None,
            command: Cmd::Read,
        };
        assert!(request(req.clone(), &sink).await.is_err());
        req.session_id = None;
        assert!(request(req, &sink).await.is_err());
        let events = events.lock().unwrap();
        let [start, finish] = events.as_slice() else { panic!("Expected two events: {events:?}") };
        assert_eq!(start["kind"], "started");
        assert_eq!(start["file"]["folder"], "Mobile");
        assert_eq!(start["file"]["name"], "Checkout");
        assert_eq!(finish["kind"], "finished");
        assert_eq!(start["run"], finish["run"]);
    }

    #[cfg(any(feature = "desktop", feature = "serve"))]
    #[test]
    fn open_editor_must_confirm_a_saved_or_clean_canvas() {
        for receipt in [
            json!({"open": false}),
            json!({"open": true, "status": "saved"}),
            json!({"open": true, "status": "clean"}),
        ] {
            assert!(check_flush_receipt(&receipt).is_ok(), "{receipt}");
        }
        for receipt in [
            json!({"open": true, "status": "error"}),
            json!({"ok": true}),
        ] {
            assert!(check_flush_receipt(&receipt).is_err(), "{receipt}");
        }
        let conflict = check_flush_receipt(&json!({"open": true, "conflict": true})).unwrap_err();
        assert!(conflict.to_string().contains("save conflict"));
        let error = check_flush_receipt(&json!({"open": true, "error": "disk full"})).unwrap_err();
        assert!(error.to_string().contains("disk full"));
    }

    #[cfg(any(feature = "desktop", feature = "serve"))]
    #[tokio::test]
    async fn editor_names_the_owner_only_for_a_matching_preview() -> anyhow::Result<()> {
        let slot = PreviewSlot {
            sink: Sink::new(|_, _| {}),
            owner: "session-a".into(),
            writer: Mutex::new(()),
            draft: watch::Sender::new(Some(Arc::new(Draft {
                base: "saved".into(),
                content: "draft".into(),
            }))),
        };
        assert_eq!(
            encode_editor_document("saved".into(), Some(&slot), false).await?,
            json!({"content":"saved","preview":"draft","owner":"session-a"})
        );
        assert_eq!(
            encode_editor_document("new revision".into(), Some(&slot), false).await?,
            json!("new revision")
        );
        Ok(())
    }

    #[test]
    fn used_fonts_resolve_tokens_and_skip_non_text_defaults() {
        let layer = |id, kind, family, parent: Option<&str>| json!({
            "id":id, "page":"page-1", "parent":parent, "name":id, "kind":kind,
            "text":"", "x":0, "y":0, "effects":[], "style":{"fontFamily":family}
        });
        let raw = json!({"version":1,
            "tokens":[{"id":"body","name":"Body","kind":"Font family","value":"'Family, One', serif"}],
            "elements":[layer("title","Text","inherit",Some("frame")),layer("body","Text","serif",None),layer("box","Rectangle","system-ui",None),layer("frame","Frame","@body",None)]
        });
        let command = Cmd::Fonts { families: vec![], used: true };
        let result = evaluate(&raw.to_string(), &command, "").unwrap();
        assert_eq!(result.data["families"], json!(["Family, One", "serif"]));
        assert!(result.content.is_none());
    }

    #[tokio::test]
    async fn rendering_one_canvas_allows_edits_on_another() {
        let key = (String::new(), String::new(), "First".to_owned());
        let _writer = lock_document(&key).await;
        let other = (String::new(), String::new(), "Second".to_owned());
        let _other = tokio::time::timeout(Duration::from_secs(1), lock_document(&other))
            .await
            .unwrap();
        assert!(
            tokio::time::timeout(Duration::from_millis(10), lock_document(&key))
                .await
                .is_err()
        );
    }

    #[test]
    fn an_oversize_edit_can_still_be_undone() {
        let edit = |name: &str| Edit {
            key: Default::default(),
            before: String::new(),
            after: name.into(),
            undone: false,
        };
        let mut history = VecDeque::from([edit("previous"), edit("large import")]);
        trim_history(&mut history, 4);
        assert_eq!(history.len(), 1);
        assert_eq!(history[0].after, "large import");
    }

    #[test]
    fn batch_style_resizes_vector_geometry_once() {
        let run = |doc: &str, args: Value| {
            let cmd = serde_json::from_value(json!({"group":"layer","args":args})).unwrap();
            evaluate(doc, &cmd, "")
        };
        let vector = run(
            r#"{"version":1,"elements":[]}"#,
            json!({"op":"add","kind":"Vector","page":"page-1","path":"M0 0L10 10"}),
        ).unwrap();
        let result = run(
            &vector.content.unwrap(),
            json!({"op":"style","id":vector.data["id"],"property":"width=20px","value":"height=30px","pairs":["opacity=50%"]}),
        ).unwrap();
        let doc: Value = serde_json::from_str(&result.content.unwrap()).unwrap();
        let layer = &doc["elements"][0];
        assert_eq!(layer["path"]["width"], 20);
        assert_eq!(layer["path"]["height"], 30);
        assert_eq!(layer["style"]["opacity"], "50%");
    }

    #[test]
    fn transfers_svg_in_quickjs() {
        let cmd = serde_json::from_value(json!({"group":"import-svg","args":{"page":"page-1","x":0,"y":0,"markup":"<svg><path d='M0 0h24'/></svg>"}})).unwrap();
        let imported = evaluate(r#"{"version":1,"elements":[]}"#, &cmd, "").unwrap();
        let export = serde_json::from_value(
            json!({"group":"export-svg","args":{"id":imported.data["root"]}}),
        )
        .unwrap();
        let result = evaluate(&imported.content.unwrap(), &export, "").unwrap();
        assert!(result.content.is_none());
        assert!(result.data["markup"]
            .as_str()
            .unwrap()
            .contains("M0 0 L24 0"));
    }

    #[test]
    fn edits_text_ranges_in_quickjs() {
        let run = |doc: &str, args: Value| {
            let cmd = serde_json::from_value(json!({"group":"layer","args":args})).unwrap();
            evaluate(doc, &cmd, "")
        };
        let layer = run(r#"{"version":1,"elements":[]}"#, json!({"op":"add","kind":"Text","page":"page-1"})).unwrap();
        let id = &layer.data["id"];
        let runs = json!([{"start":0,"end":2,"style":{"fontWeight":"700"}}]);
        let edit = run(&layer.content.unwrap(), json!({"op":"text","id":id,"text":"Hi!","runs":runs.to_string()})).unwrap();
        let changed = run(&edit.content.unwrap(), json!({"op":"text-range","id":id,"start":1,"end":3,"style":r##"{"color":"#abcdef"}"##})).unwrap();
        let info = run(&changed.content.unwrap(), json!({"op":"info","id":id})).unwrap();
        assert!(info.content.is_none());
        assert_eq!(info.data["text"], "Hi!");
        assert_eq!(info.data["runs"][1]["style"], json!({"color":"#abcdef","fontWeight":"700"}));
    }

    #[test]
    fn compiles_react_layers_in_quickjs() {
        let run = |doc: &str, args: Value| {
            let cmd = serde_json::from_value(json!({"group":"layer","args":args})).unwrap();
            evaluate(doc, &cmd, "")
        };
        let add = run(
            r#"{"version":1,"elements":[]}"#,
            json!({"op":"add","kind":"React","page":"page-1","name":"Card"}),
        )
        .unwrap();
        let id = add.data["id"].clone();
        let doc = add.content.unwrap();
        let code = "import { motion } from \"motion/react\";\nexport default () => <motion.div animate={{ x: 4 }} />;\n";
        let edit = run(&doc, json!({"op":"code","id":id,"code":code})).unwrap();
        assert_eq!(edit.data["packages"], json!(["motion/react"]));
        let saved: Value = serde_json::from_str(&edit.content.unwrap()).unwrap();
        assert_eq!(saved["elements"][0]["code"], code);
        let broken = run(
            &doc,
            json!({"op":"code","id":id,"code":"export default () => <div>;"}),
        );
        let error = broken.err().unwrap().to_string();
        assert!(error.contains("Line 1:"), "{error}");
        // Sucrase recurses per nesting level; a real component nests far deeper than one div.
        let deep = format!(
            "export default () => {{ const f = {}1{}; return {}x{}; }};\n",
            "() => ({ a: [".repeat(60),
            "] })".repeat(60),
            "<div>".repeat(200),
            "</div>".repeat(200),
        );
        run(&doc, json!({"op":"code","id":id,"code":deep})).unwrap();
        let styled = run(&doc, json!({"op":"css","id":id,"css":".a{color:red}"})).unwrap();
        let styled = styled.content.unwrap();
        assert!(styled.contains(".a{color:red}"));
        let cleared = run(&styled, json!({"op":"css","id":id,"clear":true})).unwrap();
        assert!(!cleared.content.unwrap().contains("\"css\""));
        assert!(run(&doc, json!({"op":"css","id":id,"css":"é".repeat(262145)})).is_err());
        assert!(run(&doc, json!({"op":"css","id":id,"css":"","clear":true})).is_err());
    }

    #[test]
    fn replaces_vector_geometry_in_quickjs() {
        let run = |doc: &str, args: Value| {
            let cmd = serde_json::from_value(json!({"group":"layer","args":args})).unwrap();
            evaluate(doc, &cmd, "").unwrap()
        };
        let add = run(
            r#"{"version":1,"elements":[]}"#,
            json!({"op":"add","kind":"Vector","page":"page-1","path":"m4 5h8","x":10}),
        );
        let replace = run(
            &add.content.unwrap(),
            json!({"op":"path","id":add.data["id"],"d":"m2 3v9"}),
        );
        let doc: Value = serde_json::from_str(&replace.content.unwrap()).unwrap();
        let l = &doc["elements"][0];
        let command = |group: &str, args: Value| {
            serde_json::from_value(json!({"group": group, "args": args})).unwrap()
        };
        let raw = doc.to_string();
        let resize = command(
            "layer",
            json!({"op":"resize","id":l["id"],"width":"4px","height":"18px"}),
        );
        let resized: Value =
            serde_json::from_str(&evaluate(&raw, &resize, "").unwrap().content.unwrap()).unwrap();
        assert_eq!(resized["elements"][0]["path"]["d"], "M0 0 L0 18");
        let set_color = |value: &str| {
            command(
                "effect",
                json!({"op":"set","layer":l["id"],"id":l["effects"][1]["id"],"field":"color","value":value}),
            )
        };
        assert!(evaluate(&raw, &set_color("oklch(55% 0.2 270)"), "").is_ok());
        assert!(evaluate(&raw, &set_color("url(external.svg)"), "").is_err());
        assert_eq!(l["x"], 16);
        assert_eq!(l["y"], 8);
        assert_eq!(
            l["path"],
            json!({"d":"M0 0 L0 9","width":1,"height":9,"fillRule":"nonzero"})
        );
    }

    #[tokio::test]
    async fn ending_a_turn_discards_only_its_owners_previews() {
        let events = Arc::new(StdMutex::new(Vec::new()));
        let seen = events.clone();
        let sink = Sink::new(move |event, payload| {
            assert_eq!(event, "canvas_preview_changed");
            seen.lock().unwrap().push(payload);
        });
        let key = |name: &str| ("preview-test".to_owned(), String::new(), name.to_owned());
        for (name, owner) in [("Checkout", "owner-a"), ("Receipt", "owner-b")] {
            DRAFTS.lock().await.insert(
                key(name),
                Arc::new(PreviewSlot {
                    sink: sink.clone(),
                    owner: owner.into(),
                    writer: Mutex::new(()),
                    draft: watch::Sender::new(Some(Arc::new(Draft {
                        base: String::new(),
                        content: String::new(),
                    }))),
                }),
            );
        }
        let other = DRAFTS.lock().await.get(&key("Receipt")).unwrap().clone();
        let busy = other.writer.lock().await;
        tokio::time::timeout(Duration::from_secs(2), retire_previews("owner-a"))
            .await
            .unwrap();
        drop(busy);
        assert!(!DRAFTS.lock().await.contains_key(&key("Checkout")));
        assert!(DRAFTS.lock().await.contains_key(&key("Receipt")));
        assert_eq!(events.lock().unwrap()[0]["canvas"], "Checkout");
        retire_previews("owner-b").await;
    }
}

/// Verify the selected agent before preparing an explicitly requested normal task.
pub(crate) async fn generate_image(
    session_id: String,
    project: String,
    folder: String,
    canvas: String,
    prompt: String,
    harness: Option<crate::harness::Harness>,
    accept_plan_usage: bool,
    layer: Option<String>,
    fill: Option<String>,
) -> Result<Value> {
    ensure!(
        accept_plan_usage,
        "Acknowledge a normal agent task with its usual project tools, permissions and provider charges before generation"
    );
    ensure!(!prompt.trim().is_empty(), "Enter an image prompt");
    ensure!(
        layer.is_some() == fill.is_some(),
        "Choose both layer and fill, or neither"
    );
    let sessions = crate::store::read_index().await?;
    let selected = sessions.iter().find(|item| item.session_id == session_id);
    let agent = selected
        .map(|item| item.harness)
        .or(harness)
        .context("Choose an installed agent in the canvas editor first")?;
    if let Some(selected) = selected {
        ensure!(
            selected.project_path == project,
            "Select a conversation in this attached project"
        );
    }
    ensure!(
        crate::binpath::agent_available(agent).await,
        "The selected agent is not installed"
    );
    let raw = library::read(project.clone(), folder.clone(), canvas.clone(), false).await?;
    validate_generation_target(&raw, layer.as_deref(), fill.as_deref())?;
    if agent == crate::harness::Harness::Codex {
        codex_subscription_generation(selected.map_or(project.as_str(), |item| item.cwd.as_str())).await?;
    } else {
        ensure!(generation_verified(&crate::store::list_session_events(&session_id).await?),
            "This agent has not advertised an image-generation tool. Open its conversation and connect or enable an already installed image generator, then retry. Carbon installs nothing and requests no keys.");
    }
    let location = json!({"project":project,"folder":folder,"canvas":canvas});
    let placement = json!({"layer":layer,"fill":fill});
    let task = format!("The user explicitly requests one generated image and acknowledges a normal task with this agent's usual tools and project permissions. This is not restricted to image tools. Use your actual image-generation tool and current model. Install nothing, request no keys, and do not use an API-key fallback. If the tool or account cannot generate, report the exact failure and stop. Image description: {}\nCanvas location: {}. Target: {}. Read this canvas to find the active page ID. After the tool returns a PNG, run carbon canvas with that project, folder and canvas, then store-generated --file TOOL_OUTPUT_PATH --page PAGE_ID (and --layer/--fill when specified). Carbon must save the bytes and place the image; do not write directly to .carbon/canvas-media or substitute another placement command. A submitted task is not a saved image. Report success only after store-generated returns saved:true. Do not generate additional images without another explicit request.", json!(prompt), location, placement);
    Ok(json!({"status":"ready", "prompt":task}))
}

/// Commit generator bytes through Carbon's confined writer and normal canvas edit pipeline.
pub(crate) async fn place_generated_png(
    project: String,
    folder: String,
    canvas: String,
    page: String,
    image: String,
    layer: Option<String>,
    fill: Option<String>,
    sink: &Sink,
) -> Result<Value> {
    ensure!(
        layer.is_some() == fill.is_some(),
        "Choose both layer and fill, or neither"
    );
    ensure!(
        image.len() <= (16 << 20) * 4 / 3 + 4,
        "Generated image exceeds 16 MiB"
    );
    let bytes = STANDARD
        .decode(image)
        .context("Generator returned invalid base64 image data")?;
    let root = library::document_root(project.clone()).await?;
    let key = (project.clone(), folder.clone(), canvas.clone());
    let _writer = lock_document(&key).await;
    let raw = library::read(project.clone(), folder.clone(), canvas.clone(), false).await?;
    validate_generation_target(&raw, layer.as_deref(), fill.as_deref())?;
    let command = match (layer, fill) {
        (Some(layer), Some(id)) => Cmd::Effect(EffectAction::Image {
            layer,
            id,
            path: "Generated image.png".into(),
        }),
        _ => Cmd::Layer(LayerAction::Media {
            page,
            path: "Generated image.png".into(),
            parent: None,
            x: None,
            y: None,
        }),
    };
    let input = if matches!(command, Cmd::Effect(_)) {
        format!("data:image/png;base64,{}", STANDARD.encode(&bytes))
    } else {
        STANDARD.encode(&bytes)
    };
    let req = CanvasRequest {
        session_id: None,
        project,
        folder,
        canvas: Some(canvas),
        revision: None,
        viewport: None,
        board_size: None,
        board_font: None,
        command,
    };
    let media = tokio::task::spawn_blocking(move || crate::canvas_media::write_png(&root, &bytes))
        .await??;
    #[cfg(any(feature = "desktop", feature = "serve"))]
    if needs_renderer(&req.command) {
        crate::headless::prepare_canvas_renderer()
            .await
            .map_err(anyhow::Error::msg)?;
    }
    let (raw, outcome) = execute(raw, &req, input).await?;
    let content = outcome
        .content
        .context("Generated image did not produce a canvas edit")?;
    let mut history = HISTORY.lock().await;
    commit(&mut history, &key, raw, content).await?;
    let path = media.retain();
    let _ = changed(sink, &req);
    Ok(json!({"status":"saved", "saved":true, "path":path, "data":outcome.data}))
}

fn validate_generation_target(raw: &str, layer: Option<&str>, fill: Option<&str>) -> Result<()> {
    if let (Some(layer), Some(fill)) = (layer, fill) {
        let doc: Value = serde_json::from_str(raw)?;
        let target = doc["elements"]
            .as_array()
            .and_then(|layers| layers.iter().find(|v| v["id"] == layer))
            .context("Unknown target layer")?;
        ensure!(
            target["effects"].as_array().is_some_and(|effects| effects
                .iter()
                .any(|v| v["id"] == fill && v["kind"] == "Fill")),
            "Choose an existing fill on the target layer"
        );
    }
    Ok(())
}

/// Read the installed CLI's feature gate and auth mode without making a model call.
async fn codex_subscription_generation(project: &str) -> Result<()> {
    async fn probe(project: &str, args: &[&str]) -> Result<std::process::Output> {
        let bin = crate::binpath::codex().await;
        let mut command = crate::binpath::command(&bin);
        command
            .args(args)
            .current_dir(project)
            .env("PATH", crate::harness::agent_path(&bin))
            .stdin(std::process::Stdio::null())
            .kill_on_drop(true);
        tokio::time::timeout(Duration::from_secs(10), command.output())
            .await
            .with_context(|| {
                format!(
                    "Installed Codex timed out checking {}. Retry after checking the CLI.",
                    args.join(" ")
                )
            })?
            .with_context(|| format!("Could not run installed Codex to check {}", args.join(" ")))
    }
    let features = probe(project, &["features", "list"]).await?;
    ensure!(
        features.status.success(),
        "Installed Codex could not report its features. Check the CLI before generating."
    );
    let enabled = String::from_utf8_lossy(&features.stdout).lines().find_map(|line| {
        let fields: Vec<_> = line.split_whitespace().collect();
        (fields.first() == Some(&"image_generation")).then(|| fields.last() == Some(&"true"))
    }).context("Installed Codex does not report an image_generation capability. Choose an already installed agent with verified support.")?;
    ensure!(enabled, "Image generation is disabled in the selected Codex configuration. Enable it in your existing agent configuration before requesting generation.");
    let auth = probe(project, &["login", "status"]).await?;
    let success = auth.status.success();
    let auth = format!(
        "{}\n{}",
        String::from_utf8_lossy(&auth.stdout),
        String::from_utf8_lossy(&auth.stderr)
    );
    if !success {
        if auth.to_ascii_lowercase().contains("not logged in")
            || auth.to_ascii_lowercase().contains("logged out")
        {
            anyhow::bail!("Codex is logged out. Sign in through the installed Codex CLI; Carbon requests no keys.");
        }
        anyhow::bail!("Codex login-status probe failed. Run codex login status in the selected agent environment before retrying.");
    }
    ensure!(auth.lines().any(|line| line.trim() == "Logged in using ChatGPT"), "Selected Codex does not report a ChatGPT subscription login. Choose the existing subscription account; Carbon will not use an API-key fallback.");
    Ok(())
}

/// Session tool evidence gates adapters without native capability discovery.
fn generation_verified(events: &[crate::events::AgentEvent]) -> bool {
    use crate::events::AgentEventPayload::*;
    let mut advertised = false;
    let mut succeeded = false;
    let mut calls = std::collections::HashSet::new();
    for event in events {
        match &event.payload {
            TurnStarted(info) => {
                advertised = info
                    .tools
                    .iter()
                    .any(|t| crate::pages::images::generation_tool(t));
                calls.clear();
            }
            ToolCallStarted { call_id, name, .. }
                if crate::pages::images::generation_tool(name) =>
            {
                calls.insert(call_id);
            }
            ToolCallCompleted { call_id, result }
                if calls.contains(call_id) && !result.is_error && !result.images.is_empty() =>
            {
                succeeded = true
            }
            _ => {}
        }
    }
    advertised || succeeded
}

#[cfg(test)]
mod generation_tests {
    use super::*;

    #[test]
    fn generation_rejects_stale_or_ambiguous_window_receipts() {
        for result in [
            json!({"ok":true}),
            json!({"submitted":true}),
            json!({"status":"submitted","submitted":true,"saved":true,"sessionId":"agent"}),
        ] {
            assert!(window_reply(result.clone(), true)
                .unwrap_err()
                .to_string()
                .contains("Update"));
            assert!(window_reply(json!({"canvasResult":result}), true).is_err());
        }
    }

    #[test]
    fn generation_unwraps_receipts_and_keeps_the_used_canvas_for_attribution() {
        let receipt =
            json!({"status":"submitted","submitted":true,"saved":false,"sessionId":"agent"});
        let file = json!({"project":"/project","folder":"nested","name":"Artwork"});
        let (result, used) =
            window_reply(json!({"usedCanvas":file,"canvasResult":receipt}), true).unwrap();
        assert_eq!(result, receipt);
        assert_eq!(used.unwrap().folder, "nested");
        assert_eq!(window_reply(receipt.clone(), true).unwrap().0, receipt);
        let saved = json!({"status":"saved","saved":true,"path":".carbon/canvas-media/image.png"});
        assert_eq!(window_reply(saved.clone(), true).unwrap().0, saved);
        assert_eq!(
            window_reply(json!({"canvasResult":{"ok":true}}), false)
                .unwrap()
                .0,
            json!({"ok":true})
        );
    }

    #[tokio::test]
    async fn empty_generation_never_reaches_an_agent() {
        assert!(generate_image(
            "".into(),
            "".into(),
            "".into(),
            "".into(),
            " ".into(),
            None,
            true,
            None,
            None
        )
        .await
        .unwrap_err()
        .to_string()
        .contains("prompt"));
    }
}
