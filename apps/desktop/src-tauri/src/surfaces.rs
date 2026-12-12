//! The browser tab or canvas a tool call acted on, for the card the
//! conversation draws over a run of them (CBN-337).
//!
//! A `carbon browser` step answers with a picture of the agent's tab, which
//! the socket strips and files under the session's attachments before the CLI
//! prints its answer; a `carbon canvas` command records the canvas it touched.
//! Both land before the shell call they ran in completes, so `ingest` stamps
//! the newest one onto that call's result. Only calls opened as one of these
//! commands are stamped: another call finishing beside it must not take the
//! picture.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Instant;

use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde_json::Value;

use crate::events::{AgentEvent, AgentEventPayload, ToolSurface, ToolType};
use crate::session_canvases::CanvasLink;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Browser,
    Canvas,
}

/// The newest frame per session, and whether a call took it.
static FRAMES: Mutex<Option<HashMap<String, Frame>>> = Mutex::new(None);
/// The newest canvas per session, with when it landed.
static CANVASES: Mutex<Option<HashMap<String, (Instant, CanvasLink)>>> = Mutex::new(None);
/// Calls open as one of these commands, keyed by session and call id. A call
/// that never completes stays until the session is deleted or settled.
///
/// Matching is by session and time alone, so a background subagent browsing
/// beside the main thread can stamp the other's picture. Both are the same
/// session's tab, so the picture is still true, only a step early or late.
static OPEN: Mutex<Option<HashMap<(String, String), (Kind, Instant)>>> = Mutex::new(None);

/// The key a browser answer carries its picture under, between the process
/// that ran the step and the socket. Never reaches the CLI.
pub const FRAME_KEY: &str = "frame";

/// Takes the picture off a `carbon browser` answer and files it for the
/// session, so the CLI is not handed a JPEG and the next stamp can find it.
pub async fn keep_frame(session_id: &str, data: &mut Value) {
    let Some(frame) = data.as_object_mut().and_then(|o| o.remove(FRAME_KEY)) else {
        return;
    };
    let Some(bytes) = frame["jpeg"].as_str().and_then(|b| STANDARD.decode(b).ok()) else {
        return;
    };
    let text = |key: &str| frame[key].as_str().filter(|t| !t.is_empty()).map(str::to_string);
    let (url, title) = (text("url"), text("title"));
    let path = match crate::attachments::write_frame(session_id, &bytes).await {
        Ok(path) => path,
        Err(e) => {
            eprintln!("browser frame not kept: {e:#}");
            return;
        }
    };
    let surface = ToolSurface::Browser { frame: Some(path), url, title };
    if let Some(unused) = replace_frame(session_id, surface) {
        let _ = tokio::fs::remove_file(unused).await;
    }
}

/// Makes `surface` the session's newest frame, answering the file of the one
/// it replaced if no call took it: `click && click` pictures twice and a call
/// takes only its last, which would leave the first on disk for good.
fn replace_frame(session_id: &str, surface: ToolSurface) -> Option<String> {
    let frame = Frame { surface, taken: false };
    let old = FRAMES.lock().unwrap().get_or_insert_with(HashMap::new).insert(session_id.to_string(), frame)?;
    match old {
        Frame { taken: false, surface: ToolSurface::Browser { frame: Some(path), .. } } => Some(path),
        _ => None,
    }
}

struct Frame {
    surface: ToolSurface,
    taken: bool,
}

/// A `carbon canvas` command touched `canvas` for this session.
pub fn note_canvas(session_id: &str, canvas: &CanvasLink) {
    CANVASES
        .lock()
        .unwrap()
        .get_or_insert_with(HashMap::new)
        .insert(session_id.to_string(), (Instant::now(), canvas.clone()));
}

/// Records a browser or canvas call opening, and stamps one closing with what
/// it left on screen. Subagent calls too: their rows draw in the subagent's
/// own view, and a frame is no less true there.
pub fn stamp(session_id: &str, event: &mut AgentEvent) {
    match &mut event.payload {
        AgentEventPayload::ToolCallStarted { call_id, tool_type: ToolType::Shell, input, .. } => {
            let Some(kind) = command_kind(input) else { return };
            OPEN.lock()
                .unwrap()
                .get_or_insert_with(HashMap::new)
                .insert((session_id.to_string(), call_id.clone()), (kind, Instant::now()));
        }
        AgentEventPayload::ToolCallCompleted { call_id, result } => {
            let key = (session_id.to_string(), call_id.clone());
            let Some((kind, opened)) = OPEN.lock().unwrap().as_mut().and_then(|m| m.remove(&key)) else {
                return;
            };
            result.surface = match kind {
                // Read-only verbs take no picture, so a call that ran only
                // those shows the newest one, which is still the page.
                Kind::Browser => FRAMES.lock().unwrap().as_mut().and_then(|m| m.get_mut(session_id)).map(|frame| {
                    frame.taken = true;
                    frame.surface.clone()
                }),
                Kind::Canvas => CANVASES
                    .lock()
                    .unwrap()
                    .as_ref()
                    .and_then(|m| m.get(session_id))
                    .filter(|(at, _)| *at >= opened)
                    .map(|(_, canvas)| ToolSurface::Canvas { canvas: canvas.clone() }),
            };
        }
        _ => {}
    }
}

/// Forgets a session's state, for delete and settle. The frames themselves
/// go with the session's attachments.
pub fn forget(session_id: &str) {
    if let Some(m) = FRAMES.lock().unwrap().as_mut() {
        m.remove(session_id);
    }
    if let Some(m) = CANVASES.lock().unwrap().as_mut() {
        m.remove(session_id);
    }
    if let Some(m) = OPEN.lock().unwrap().as_mut() {
        m.retain(|(session, _), _| session != session_id);
    }
}

/// Whichever string in a shell call's input runs `carbon browser` or
/// `carbon canvas`, since each harness shapes a command its own way.
fn command_kind(input: &Value) -> Option<Kind> {
    let strings: Vec<&str> = match input {
        Value::Object(map) => map
            .values()
            .flat_map(|v| match v {
                Value::String(s) => vec![s.as_str()],
                Value::Array(items) => items.iter().filter_map(Value::as_str).collect(),
                _ => vec![],
            })
            .collect(),
        _ => vec![],
    };
    strings.into_iter().find_map(runs)
}

/// The command a shell line runs, where it is one of ours: opening the line,
/// after a separator, or quoted after `-c` the way Codex wraps every command.
/// `rg 'carbon browser'` only quotes it. Kept in step with `surfaceKind` in
/// transcript.ts, which draws the card from the same reading.
pub fn runs(line: &str) -> Option<Kind> {
    let mut from = 0;
    while let Some(found) = line[from..].find("carbon") {
        let at = from + found;
        from = at + "carbon".len();
        // A path to the binary is still the binary: `~/.local/bin/carbon`.
        let token = line[..at]
            .rfind(|c: char| c.is_whitespace() || ";&|('\"".contains(c))
            .map_or(0, |i| i + 1);
        if token < at && !line[..at].ends_with('/') {
            continue;
        }
        if !opens_command(&line[..token]) {
            continue;
        }
        let rest = &line[from..];
        let gap = rest.len() - rest.trim_start().len();
        if gap == 0 {
            continue;
        }
        let rest = rest.trim_start();
        let kind = if rest.starts_with("browser") {
            (Kind::Browser, "browser".len())
        } else if rest.starts_with("canvas") {
            (Kind::Canvas, "canvas".len())
        } else {
            continue;
        };
        let after = rest.as_bytes().get(kind.1);
        if after.is_none_or(|b| !(b.is_ascii_alphanumeric() || *b == b'_' || *b == b'-')) {
            return Some(kind.0);
        }
    }
    None
}

/// Whether what precedes a word puts it in command position.
fn opens_command(before: &str) -> bool {
    let trimmed = before.trim_end();
    let Some(last) = trimmed.chars().last() else { return true };
    if ";&|(\n".contains(last) {
        return true;
    }
    // `zsh -lc 'carbon …'`: a quote straight after a flag ending in `c`.
    if (last == '\'' || last == '"') && trimmed.len() == before.len() {
        let flag = trimmed[..trimmed.len() - 1].trim_end();
        let word = flag.rsplit(char::is_whitespace).next().unwrap_or("");
        return flag.len() < trimmed.len() - 1
            && word.starts_with('-')
            && word.ends_with('c')
            && word[1..].chars().all(|c| c.is_ascii_alphabetic());
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The cases `surfaceKind` in transcript.ts reads too, from the same file,
    /// so the card and the stamp can never disagree on a command.
    #[test]
    fn reads_the_commands_it_runs_and_not_the_ones_that_quote_it() {
        let table: serde_json::Value = serde_json::from_str(include_str!("fixtures/surface_commands.json")).unwrap();
        let cases = |key: &str| table[key].as_array().unwrap().iter().map(|c| c.as_str().unwrap().to_string()).collect::<Vec<_>>();
        for line in cases("browser") {
            assert_eq!(runs(&line), Some(Kind::Browser), "{line}");
        }
        for line in cases("canvas") {
            assert_eq!(runs(&line), Some(Kind::Canvas), "{line}");
        }
        for line in cases("none") {
            assert_eq!(runs(&line), None, "{line}");
        }
    }

    #[test]
    fn stamps_only_the_call_that_ran_the_step() {
        use crate::events::ToolResult;
        use crate::harness::Harness;
        let session = "surfaces-test";
        let event = |payload| AgentEvent::mint(session.into(), Harness::ClaudeCode, 0, None, None, payload);
        let started = |id: &str, command: &str| event(AgentEventPayload::ToolCallStarted {
            call_id: id.into(),
            name: "Bash".into(),
            tool_type: ToolType::Shell,
            input: serde_json::json!({ "command": command }),
            raw_input: None,
            title: None,
        });
        let completed = |id: &str| event(AgentEventPayload::ToolCallCompleted {
            call_id: id.into(),
            result: ToolResult {
                surface: None,
                text: String::new(),
                is_error: false,
                structured: None,
                exit_code: None,
                duration_ms: None,
                images: vec![],
            },
        });
        let surface = |event: &AgentEvent| match &event.payload {
            AgentEventPayload::ToolCallCompleted { result, .. } => result.surface.clone(),
            _ => None,
        };

        stamp(session, &mut started("a", "carbon browser click @e1"));
        stamp(session, &mut started("b", "ls"));
        let link = CanvasLink { project: "/p".into(), folder: String::new(), name: "Home".into(), archived: false };
        stamp(session, &mut started("c", "carbon canvas layer ls"));
        let shot = |path: &str| ToolSurface::Browser { frame: Some(path.into()), url: None, title: None };
        assert_eq!(replace_frame(session, shot("/f.jpg")), None);
        note_canvas(session, &link);

        let mut b = completed("b");
        stamp(session, &mut b);
        assert!(surface(&b).is_none());
        let mut a = completed("a");
        stamp(session, &mut a);
        assert!(matches!(surface(&a), Some(ToolSurface::Browser { frame: Some(f), .. }) if f == "/f.jpg"));
        let mut c = completed("c");
        stamp(session, &mut c);
        assert!(matches!(surface(&c), Some(ToolSurface::Canvas { canvas }) if canvas.name == "Home"));

        // A read takes no picture, so its call shows the page as last seen.
        stamp(session, &mut started("d", "carbon browser get title"));
        let mut d = completed("d");
        stamp(session, &mut d);
        assert!(matches!(surface(&d), Some(ToolSurface::Browser { frame: Some(f), .. }) if f == "/f.jpg"));

        // A taken frame stays on disk when replaced; one nobody took goes.
        assert_eq!(replace_frame(session, shot("/g.jpg")), None);
        assert_eq!(replace_frame(session, shot("/h.jpg")).as_deref(), Some("/g.jpg"));

        // A canvas noted before the call opened is another call's.
        stamp(session, &mut started("e", "carbon canvas layer ls"));
        CANVASES.lock().unwrap().as_mut().unwrap().get_mut(session).unwrap().0 -= std::time::Duration::from_secs(5);
        let mut e = completed("e");
        stamp(session, &mut e);
        assert!(surface(&e).is_none());
        forget(session);
    }

    /// The CLI is never handed the JPEG, even one too broken to keep.
    #[tokio::test]
    async fn strips_the_frame_before_the_cli_sees_it() {
        let mut data = serde_json::json!({
            "url": "https://example.com",
            "frame": { "jpeg": STANDARD.encode(b"not a jpeg"), "url": "https://example.com", "title": "x" },
        });
        keep_frame("surfaces-strip-test", &mut data).await;
        assert_eq!(data, serde_json::json!({ "url": "https://example.com" }));
        assert!(FRAMES.lock().unwrap().as_ref().is_none_or(|m| !m.contains_key("surfaces-strip-test")));
    }
}
