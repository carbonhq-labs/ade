use crate::events::{AgentEvent, AgentEventPayload as Event, FileChange, ToolType};
use crate::sink::Sink;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    path::Path,
    sync::atomic::{AtomicU64, Ordering},
};
use ts_rs::TS;

#[derive(Clone, Debug, PartialEq, Eq, Hash, Deserialize, Serialize, TS)]
#[ts(export, export_to = "events.ts")]
pub struct CanvasLink {
    pub project: String,
    pub folder: String,
    pub name: String,
    #[serde(default)]
    pub archived: bool,
}

impl CanvasLink {
    pub(crate) fn same_path(&self, other: &Self) -> bool {
        self.project == other.project && self.folder == other.folder && self.name == other.name
    }
}

static NEXT_ACTIVITY: AtomicU64 = AtomicU64::new(1);

/// Close the activity even if an agent's command fails or is cancelled.
pub(crate) struct CanvasActivity {
    run: u64,
    sink: Sink,
}

impl CanvasActivity {
    /// Marks the command's document before dispatch can wait on editor or renderer work.
    pub(crate) fn start(file: &CanvasLink, sink: &Sink) -> Self {
        let run = NEXT_ACTIVITY.fetch_add(1, Ordering::Relaxed);
        activity_started(run, file, sink);
        Self { run, sink: sink.clone() }
    }
}

impl Drop for CanvasActivity {
    fn drop(&mut self) {
        activity_finished(self.run, &self.sink);
    }
}

fn activity_started(run: u64, file: &CanvasLink, sink: &Sink) {
    let _ = sink.emit("canvas_activity", json!({"kind": "started", "run": run, "file": file}));
}

fn activity_finished(run: u64, sink: &Sink) {
    let _ = sink.emit("canvas_activity", json!({"kind": "finished", "run": run}));
}

pub(crate) async fn record(
    id: &str,
    file: CanvasLink,
    sink: &Sink,
) -> Option<crate::store::SessionIndexItem> {
    crate::surfaces::note_canvas(id, &file);
    match crate::store::link_canvas(id, file).await {
        Ok(Some(item)) => {
            let _ = sink.emit(crate::orchestration::SESSION_CHANGED, &item);
            Some(item)
        }
        Ok(None) => None,
        Err(err) => {
            eprintln!("[session canvas link] {err}");
            None
        }
    }
}

const EXT: &str = ".canvas.json";

/// Older CLI requests left their explicit target only in the shell command.
fn historical_canvas_target(args: &[String]) -> Option<String> {
    let mut flags = args.iter();
    let action = loop {
        match flags.next().map(String::as_str) {
            Some("--project" | "--folder" | "--canvas" | "--revision") => {
                flags.next();
            }
            action => break action,
        }
    };
    if !matches!(
        action,
        Some(
            "read"
                | "restore"
                | "undo"
                | "redo"
                | "preview"
                | "page"
                | "layer"
                | "effect"
                | "token"
                | "stroke"
                | "comment"
                | "view"
        )
    ) {
        return None;
    }
    if action == Some("view") && flags.next().map(String::as_str) != Some("open") {
        return None;
    }
    let option = |flag: &str| {
        args.windows(2)
            .find(|pair| pair[0] == flag)
            .map(|pair| pair[1].as_str())
    };
    let name = option("--canvas")?;
    Some(
        Path::new(option("--project").unwrap_or(""))
            .join("canvases")
            .join(option("--folder").unwrap_or(""))
            .join(format!("{name}{EXT}"))
            .to_string_lossy()
            .into_owned(),
    )
}

/// Only file operands count. Printing a canvas name or searching a transcript does not open it.
fn shell_files(command: &str, historical: bool) -> Vec<String> {
    if !command.contains(EXT) && !command.contains("canvas") {
        return vec![];
    }
    let Ok(words) = shell_words::split(command) else {
        return vec![];
    };
    if let [program, flags, nested] = words.as_slice() {
        if matches!(program.rsplit('/').next(), Some("sh" | "zsh" | "bash"))
            && flags.starts_with('-')
            && flags.ends_with('c')
        {
            return shell_files(nested, historical);
        }
    }
    // A successful AND-list ran every operand. Other shell control flow leaves execution ambiguous.
    if command.contains(['|', ';', '\n', '#', '$', '`', '(', ')']) {
        return vec![];
    }
    let mut cwd = std::path::PathBuf::new();
    let mut paths = Vec::new();
    for segment in command.split("&&") {
        if segment.contains('&') {
            return vec![];
        }
        let Ok(words) = shell_words::split(segment) else {
            return vec![];
        };
        let Some((program, args)) = words.split_first() else {
            return vec![];
        };
        let bin = program.rsplit('/').next().unwrap_or(program);
        if bin == "cd" {
            match args {
                [dir] | [_, dir] if args.len() == 1 || args[0] == "--" => cwd.push(dir),
                _ => return vec![],
            }
            continue;
        }
        let mut operands = Vec::new();
        if historical && bin == "carbon" && args.first().is_some_and(|v| v == "canvas") {
            operands.extend(historical_canvas_target(&args[1..]));
        } else {
            let positional: Vec<_> = args.iter().filter(|arg| !arg.starts_with('-')).collect();
            let files = match bin {
                "cat" | "head" | "tail" | "less" | "more" | "tee" | "wc" => positional.as_slice(),
                "grep" | "rg" | "sed" | "jq"
                    if args.iter().all(|a| {
                        !a.starts_with('-')
                            || matches!(a.as_str(), "-n" | "-i" | "-r" | "-c" | "--")
                    }) =>
                {
                    positional.get(1..).unwrap_or_default()
                }
                _ => &[],
            };
            operands.extend(
                files
                    .iter()
                    .filter(|p| p.ends_with(EXT))
                    .map(|p| p.to_string()),
            );
        }
        for pair in args.windows(2) {
            if matches!(pair[0].as_str(), ">" | ">>" | "<")
                && pair[1].ends_with(EXT)
                && segment.contains(&format!(" {} ", pair[0]))
            {
                operands.push(pair[1].clone());
            }
        }
        paths.extend(
            operands
                .into_iter()
                .map(|file| cwd.join(file).to_string_lossy().into_owned()),
        );
    }
    paths
}

fn paths(input: &Value, kind: ToolType, historical: bool) -> Vec<String> {
    let input = input.get("tool_input").unwrap_or(input);
    if kind == ToolType::Shell {
        let mut files = input["command"]
            .as_str()
            .map(|command| shell_files(command, historical))
            .unwrap_or_default();
        if let Some(cwd) = input["cwd"].as_str() {
            for path in &mut files {
                *path = Path::new(cwd).join(&*path).to_string_lossy().into_owned();
            }
        }
        return files;
    }
    ["file_path", "target_file", "path"]
        .into_iter()
        .filter_map(|k| input[k].as_str())
        .chain(
            input["paths"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str),
        )
        .filter(|p| p.ends_with(EXT))
        .map(str::to_owned)
        .collect()
}

#[derive(Debug, Default)]
pub(crate) struct FileUses {
    calls: HashMap<(Option<String>, String), FileCall>,
    historical: bool,
}

#[derive(Debug)]
struct FileCall {
    kind: ToolType,
    paths: Vec<String>,
    run: u64,
}

#[derive(Default)]
pub(crate) struct FileObservation {
    used: Vec<String>,
    started: Option<(u64, Vec<String>)>,
    finished: Vec<u64>,
}

impl FileObservation {
    /// Resolve file operands once they are known, including late ACP input.
    pub(crate) async fn publish(self, session: &str, cwd: &str, sink: &Sink) {
        if let Some((run, paths)) = self.started {
            for file in resolve_paths(cwd, paths).await {
                activity_started(run, &file, sink);
            }
        }
        for run in self.finished {
            activity_finished(run, sink);
        }
        if !self.used.is_empty() {
            record_paths(session, cwd, self.used, sink).await;
        }
    }
}

impl FileCall {
    fn add_paths(&mut self, paths: Vec<String>, observation: &mut FileObservation) {
        let paths: Vec<_> = paths
            .into_iter()
            .filter(|path| !self.paths.contains(path))
            .collect();
        if !paths.is_empty() {
            self.paths.extend(paths.iter().cloned());
            observation.started = Some((self.run, paths));
        }
    }
}

impl FileUses {
    /// Highlight pending file access while keeping persistent links limited to successful calls.
    pub(crate) fn observe(&mut self, event: &AgentEvent) -> FileObservation {
        let key = |id: &String| (event.subagent.as_ref().map(|s| s.id.clone()), id.clone());
        let mut observation = FileObservation::default();
        match &event.payload {
            Event::ToolCallStarted {
                call_id,
                tool_type: kind @ (ToolType::FileRead | ToolType::FileEdit | ToolType::Shell),
                input,
                ..
            } => {
                let mut call = FileCall {
                    kind: *kind,
                    paths: Vec::new(),
                    run: NEXT_ACTIVITY.fetch_add(1, Ordering::Relaxed),
                };
                call.add_paths(paths(input, *kind, self.historical), &mut observation);
                if let Some(previous) = self.calls
                    .insert(key(call_id), call)
                    .filter(|call| !call.paths.is_empty())
                {
                    observation.finished.push(previous.run);
                }
            }
            Event::ToolCallUpdated { call_id, input } => {
                if let Some(call) = self.calls.get_mut(&key(call_id)) {
                    call.add_paths(paths(input, call.kind, self.historical), &mut observation);
                }
            }
            Event::FileEdits { call_id, edits } => {
                let files = edits
                    .iter()
                    .filter(|e| e.change != FileChange::Delete && e.path.ends_with(EXT))
                    .map(|e| e.path.clone())
                    .collect::<Vec<_>>();
                if let Some(call) = call_id.as_ref().and_then(|id| self.calls.get_mut(&key(id))) {
                    call.add_paths(files, &mut observation);
                } else if !files.is_empty() {
                    let run = NEXT_ACTIVITY.fetch_add(1, Ordering::Relaxed);
                    observation.started = Some((run, files.clone()));
                    observation.finished.push(run);
                    observation.used = files;
                }
            }
            Event::ToolCallCompleted { call_id, result } => {
                if let Some(call) = self.calls
                    .remove(&key(call_id))
                    .filter(|call| !call.paths.is_empty())
                {
                    observation.finished.push(call.run);
                    if !result.is_error && result.exit_code.unwrap_or(0) == 0 {
                        observation.used = call.paths;
                    }
                }
            }
            Event::TurnCompleted { .. } => {
                self.calls.retain(|(subagent, _), call| {
                    let ended = subagent.as_deref() == event.subagent.as_ref().map(|s| s.id.as_str());
                    if ended && !call.paths.is_empty() {
                        observation.finished.push(call.run);
                    }
                    !ended
                });
            }
            _ => {}
        }
        observation
    }
}

/// The Files tab already has an absolute path on the session's server.
pub(crate) async fn link_open_file(id: String, path: String, sink: &Sink) -> Result<(), String> {
    if !Path::new(&path).is_absolute() || !path.ends_with(EXT) {
        return Ok(());
    }
    record_paths(&id, "", vec![path], sink).await;
    Ok(())
}

pub(crate) async fn record_paths(id: &str, cwd: &str, paths: Vec<String>, sink: &Sink) {
    for file in resolve_paths(cwd, paths).await {
        record(id, file, sink).await;
    }
}

async fn resolve_paths(cwd: &str, paths: Vec<String>) -> Vec<CanvasLink> {
    let mut links = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for path in paths {
        if !seen.insert(path.clone()) {
            continue;
        }
        let Ok(path) = tokio::fs::canonicalize(Path::new(cwd).join(path)).await else {
            continue;
        };
        if !tokio::fs::metadata(&path).await.is_ok_and(|m| m.is_file()) {
            continue;
        }
        let Some(name) = path
            .file_name()
            .and_then(|n| n.to_str())
            .and_then(|n| n.strip_suffix(EXT))
        else {
            continue;
        };
        let Some(parent) = path.parent() else {
            continue;
        };
        for library in parent
            .ancestors()
            .filter(|p| p.file_name().is_some_and(|n| n == "canvases"))
        {
            let Some(project) = library.parent().and_then(Path::to_str) else {
                continue;
            };
            let folder = parent.strip_prefix(library).unwrap().to_string_lossy();
            if folder.split('/').any(|part| part.starts_with('.')) {
                continue;
            }
            if crate::canvas_library::document_root(project.to_owned())
                .await
                .is_ok()
            {
                links.push(CanvasLink {
                    project: crate::paths::plain_path(project),
                    folder: folder.into_owned(),
                    name: name.into(),
                    archived: false,
                });
                break;
            }
        }
    }
    links
}

/// Recover file operations from the page being replayed without reading older turns.
pub(crate) async fn historical(cwd: &str, events: &[AgentEvent]) -> Vec<CanvasLink> {
    let mut uses = FileUses { historical: true, ..FileUses::default() };
    let mut paths: Vec<_> = events.iter().flat_map(|e| uses.observe(e).used).collect();
    paths.reverse();
    resolve_paths(cwd, paths).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn event(payload: Value, agent: Option<&str>) -> AgentEvent {
        serde_json::from_value(json!({
            "id":"e", "sessionId":"s", "harness":"codex", "seq":1, "ts":"",
            "subagent":agent.map(|id| json!({"id":id})), "payload": payload
        }))
        .unwrap()
    }

    #[test]
    fn attributes_late_file_arguments_to_the_successful_call() {
        let mut uses = FileUses::default();
        let start = json!({"type":"tool_call_started","callId":"one","name":"Read","toolType":"file_read","input":{}});
        let update = json!({"type":"tool_call_updated","callId":"one","input":{"file_path":"canvases/order.canvas.json"}});
        let end = |failed| json!({"type":"tool_call_completed","callId":"one","result":{"text":"","isError":failed}});
        for agent in [None, Some("child")] {
            assert!(uses.observe(&event(start.clone(), agent)).used.is_empty());
        }
        let (main_run, paths) = uses.observe(&event(update.clone(), None)).started.unwrap();
        let (child_run, _) = uses.observe(&event(update, Some("child"))).started.unwrap();
        assert_eq!(paths, ["canvases/order.canvas.json"]);
        assert_ne!(main_run, child_run);
        let child = uses.observe(&event(end(true), Some("child")));
        assert!(child.used.is_empty());
        assert_eq!(child.finished, [child_run]);
        let main = uses.observe(&event(end(false), None));
        assert_eq!(main.used, ["canvases/order.canvas.json"]);
        assert_eq!(main.finished, [main_run]);
    }

    #[test]
    fn recognizes_file_operands_and_explicit_canvas_targets() {
        assert_eq!(
            shell_files(r#"/bin/zsh -lc 'cat "canvases/Order flow.canvas.json"'"#, false),
            ["canvases/Order flow.canvas.json"]
        );
        assert_eq!(
            shell_files("carbon canvas --project /repo --folder mobile --canvas cart read", true),
            ["/repo/canvases/mobile/cart.canvas.json"]
        );
        assert_eq!(
            shell_files("cd canvases && cat cart.canvas.json", false),
            ["canvases/cart.canvas.json"]
        );
        assert!(shell_files("true || cat canvases/cart.canvas.json", false).is_empty());
        assert!(shell_files("rg 'cart.canvas.json' README", false).is_empty());
        assert!(shell_files("rg --files -g cart.canvas.json", false).is_empty());
        assert!(shell_files("carbon canvas --canvas cart view state", true).is_empty());
        assert!(shell_files("echo canvases/cart.canvas.json", false).is_empty());
        assert!(shell_files("carbon canvas list --canvas cart", true).is_empty());
        assert!(shell_files("carbon canvas --canvas cart read", false).is_empty());
    }
}
