//! `carbon session read` and `carbon session wait`: what another session did,
//! read off its log rather than asked of its agent.

use super::{inbox, tasks};
use crate::{
    events::{AgentEvent, AgentEventPayload, TurnStatus},
    store::{self, SessionIndexItem, SessionStatus},
};
use anyhow::{Context, Result};
use carbon_proto::{
    DeliveryState, ReadSession, Response, SessionWaited, TranscriptItem, TranscriptPage,
    WaitSession, READ_DEFAULT_CHARS, READ_DEFAULT_ITEMS, READ_MAX_CHARS, READ_MAX_ITEMS,
    WAIT_MAX_SECS,
};
use std::time::Duration;
use tokio::io::{AsyncBufRead, AsyncBufReadExt, BufReader};

/// A forwarded wait answers inside the 120s a machine call is given, or the
/// caller reads a dropped link where the answer was "still running".
pub(super) const FORWARDED_WAIT_SECS: u64 = 100;

const POLL: Duration = Duration::from_millis(250);

/// How long a wait trusts the log over the index. The status is published a
/// few git calls before the turn's last line is appended, and a restart resets
/// a running status without logging any end, so the log may never catch up.
const SETTLE: Duration = Duration::from_secs(2);

/// One page of the session's transcript, after `after`.
pub(super) async fn read(request: ReadSession) -> Result<Response> {
    let item = indexed(&request.session_id).await?;
    let limit = request.limit.unwrap_or(READ_DEFAULT_ITEMS).clamp(1, READ_MAX_ITEMS) as usize;
    let max_chars = request.max_chars.unwrap_or(READ_DEFAULT_CHARS).clamp(1, READ_MAX_CHARS) as usize;
    let scan = scan(&request.session_id, |events| {
        page(events, request.after.unwrap_or(0), limit, max_chars, request.activity)
    })
    .await?;
    let (items, next_position, has_more) = scan;
    Ok(Response::Transcript {
        page: TranscriptPage {
            session_id: item.session_id,
            title: item.title,
            status: status_word(item.status),
            items,
            next_position,
            has_more,
        },
    })
}

/// Until the turn ends, a card blocks it or the timeout. Polls rather than
/// subscribing: status, the inbox and live cards each change in their own
/// place, and a quarter second is nothing against a turn.
pub(super) async fn wait(request: WaitSession) -> Result<Response> {
    let id = request.session_id.as_str();
    let deadline = tokio::time::Instant::now()
        + Duration::from_secs(request.timeout_secs.min(WAIT_MAX_SECS));
    let mut settle_until = None;
    loop {
        // Inbox before status: the worker publishes `in_progress` before it
        // marks a delivery submitted, so this order cannot miss both.
        let pending = delivery_pending(id).await?;
        let item = indexed(id).await?;
        // A settled session takes no mail until it is brought back.
        let busy = item.status == SessionStatus::InProgress || (pending && !item.archived);
        let questions = tasks::live_questions(id);
        let now = tokio::time::Instant::now();
        let out_of_time = now >= deadline;
        if !busy || !questions.is_empty() || out_of_time {
            let Tail { position, last_turn, settled } = scan(id, |events| tail(events)).await?;
            if !busy && !settled && questions.is_empty() && !out_of_time
                && now < *settle_until.get_or_insert(now + SETTLE)
            {
                tokio::time::sleep(POLL).await;
                continue;
            }
            return Ok(Response::Waited {
                wait: SessionWaited {
                    session_id: item.session_id,
                    status: status_word(item.status),
                    timed_out: busy && questions.is_empty(),
                    questions,
                    last_turn,
                    position,
                },
            });
        }
        tokio::time::sleep(POLL).await;
    }
}

/// The main thread's prompts (`true`) and replies, oldest first: the chat an
/// automation is drafted from. Tool calls are left out; the replies say what they found.
pub(crate) async fn conversation(id: &str) -> Result<Vec<(bool, String)>> {
    scan(id, said).await
}

async fn said<R: AsyncBufRead + Unpin>(mut lines: Lines<R>) -> Result<Vec<(bool, String)>> {
    let mut said = Vec::new();
    while let Some((_, line)) = lines.next().await? {
        // Cheap test first: most lines are tool traffic.
        if !line.contains("\"user_message\"") && !line.contains("\"assistant_text\"") {
            continue;
        }
        match main_thread(line).map(|e| e.payload) {
            Some(AgentEventPayload::UserMessage { text, .. }) if !text.trim().is_empty() => said.push((true, text)),
            Some(AgentEventPayload::AssistantText { text, .. }) if !text.trim().is_empty() => said.push((false, text)),
            _ => {}
        }
    }
    Ok(said)
}

async fn indexed(id: &str) -> Result<SessionIndexItem> {
    store::get_session_index_item(id).await?.with_context(|| {
        format!("no session {id} on this server; `carbon session ls` lists them, --machine reads another machine's")
    })
}

/// A message `carbon session send` accepted and the inbox has not yet handed
/// over. Its turn has not started, so the status still reads idle; without
/// this a wait straight after a send would answer before the work began.
async fn delivery_pending(id: &str) -> Result<bool> {
    Ok(inbox::pending_deliveries().await?.iter().any(|d| {
        d.session_id == id && matches!(d.state, DeliveryState::Accepted | DeliveryState::Submitting)
    }))
}

fn status_word(status: SessionStatus) -> String {
    serde_json::to_value(status)
        .ok()
        .and_then(|v| v.as_str().map(str::to_string))
        .unwrap_or_else(|| "idle".into())
}

type Log = Box<dyn AsyncBufRead + Unpin + Send>;

/// Runs `walk` over the session's log. A session with no log yet reads as empty.
async fn scan<T, F, Fut>(id: &str, walk: F) -> Result<T>
where
    F: FnOnce(Lines<Log>) -> Fut,
    Fut: std::future::Future<Output = Result<T>>,
{
    let path = store::get_session_path(id).await?;
    let log: Log = match tokio::fs::File::open(&path).await {
        Ok(file) => Box::new(BufReader::new(file)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Box::new(&b""[..]),
        Err(error) => return Err(error).with_context(|| format!("could not read {}", path.display())),
    };
    walk(Lines::new(log)).await
}

/// The log's complete lines, numbered from 1. A last line still being appended
/// has no newline yet and is left for the next read, so a position never names
/// half an event.
pub(super) struct Lines<R> {
    reader: R,
    line: Vec<u8>,
    position: u64,
}

impl<R: AsyncBufRead + Unpin> Lines<R> {
    fn new(reader: R) -> Self {
        Self { reader, line: Vec::new(), position: 0 }
    }

    /// Bytes, not `read_line`: an append cut inside a multibyte character is
    /// invalid UTF-8, and `read_line` fails the whole read on it.
    async fn next(&mut self) -> Result<Option<(u64, &str)>> {
        self.line.clear();
        let read = self.reader.read_until(b'\n', &mut self.line).await?;
        if read == 0 || self.line.last() != Some(&b'\n') {
            return Ok(None);
        }
        self.position += 1;
        let text = std::str::from_utf8(&self.line).unwrap_or_default();
        Ok(Some((self.position, text.trim_end())))
    }
}

/// The main conversation's events, skipping subagents and lines this build
/// cannot read. Unpersisted payloads never reach the log, so nothing else is
/// filtered here.
fn main_thread(line: &str) -> Option<AgentEvent> {
    let event: AgentEvent = serde_json::from_str(line).ok()?;
    event.subagent.is_none().then_some(event)
}

async fn page<R: AsyncBufRead + Unpin>(
    mut lines: Lines<R>,
    after: u64,
    limit: usize,
    max_chars: usize,
    activity: bool,
) -> Result<(Vec<TranscriptItem>, u64, bool)> {
    let mut items = Vec::new();
    while let Some((position, line)) = lines.next().await? {
        if position <= after {
            continue;
        }
        let Some(event) = main_thread(line) else { continue };
        let Some(item) = item(position, event, max_chars, activity) else { continue };
        if items.len() == limit {
            let next = items.last().map_or(after, |i: &TranscriptItem| i.position);
            return Ok((items, next, true));
        }
        items.push(item);
    }
    Ok((items, lines.position.max(after), false))
}

#[derive(Debug, PartialEq)]
struct Tail {
    position: u64,
    last_turn: Option<String>,
    /// No prompt is logged after the newest turn's end.
    settled: bool,
}

/// The log's length, how its newest main-thread turn ended, and whether a
/// prompt came after that end.
async fn tail<R: AsyncBufRead + Unpin>(mut lines: Lines<R>) -> Result<Tail> {
    let (mut last_turn, mut turn_at, mut prompt_at) = (None, 0, 0);
    while let Some((position, line)) = lines.next().await? {
        // Cheap test first: most lines are neither.
        if !line.contains("\"turn_completed\"") && !line.contains("\"user_message\"") {
            continue;
        }
        match main_thread(line).map(|e| e.payload) {
            Some(AgentEventPayload::TurnCompleted { status, stop_reason, .. }) => {
                last_turn = Some(outcome(&status, stop_reason.as_deref()).to_string());
                turn_at = position;
            }
            Some(AgentEventPayload::UserMessage { .. }) => prompt_at = position,
            _ => {}
        }
    }
    Ok(Tail { position: lines.position, last_turn, settled: prompt_at < turn_at || prompt_at == 0 })
}

fn outcome(status: &TurnStatus, stop_reason: Option<&str>) -> &'static str {
    if stop_reason.is_some_and(tasks::interrupted) {
        return "interrupted";
    }
    match status {
        TurnStatus::Success => "success",
        TurnStatus::Error => "error",
    }
}

fn item(position: u64, event: AgentEvent, max_chars: usize, activity: bool) -> Option<TranscriptItem> {
    let mut item = TranscriptItem {
        position,
        kind: String::new(),
        ts: event.ts,
        text: String::new(),
        truncated: false,
        from: None,
        tool: None,
        call_id: None,
        is_error: false,
    };
    let text = match event.payload {
        AgentEventPayload::UserMessage { text, from, .. } => {
            item.kind = "user".into();
            item.from = from.map(|f| f.session_id);
            text
        }
        AgentEventPayload::AssistantText { text, .. } if !text.trim().is_empty() => {
            item.kind = "assistant".into();
            text
        }
        AgentEventPayload::ToolCallStarted { call_id, name, input, raw_input, .. } if activity => {
            item.kind = "tool_call".into();
            item.tool = Some(name);
            item.call_id = Some(call_id);
            raw_input.unwrap_or_else(|| input.to_string())
        }
        AgentEventPayload::ToolCallCompleted { call_id, result } if activity => {
            item.kind = "tool_result".into();
            item.call_id = Some(call_id);
            item.is_error = result.is_error;
            result.text
        }
        AgentEventPayload::TurnCompleted { status, stop_reason, final_text, .. } if activity => {
            item.kind = "turn_end".into();
            let word = outcome(&status, stop_reason.as_deref());
            item.is_error = word == "error";
            // A failed turn's sentence is the harness's own, and it is the cure.
            match (word, final_text) {
                ("error", Some(text)) => format!("error: {text}"),
                _ => word.to_string(),
            }
        }
        AgentEventPayload::Error { message, .. } if activity => {
            item.kind = "error".into();
            item.is_error = true;
            message
        }
        _ => return None,
    };
    (item.text, item.truncated) = cut(text, max_chars);
    Some(item)
}

/// Keeps the first `max` characters, never splitting one.
fn cut(text: String, max: usize) -> (String, bool) {
    match text.char_indices().nth(max) {
        Some((end, _)) => (text[..end].to_string(), true),
        None => (text, false),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn line(seq: u64, subagent: bool, payload: serde_json::Value) -> String {
        let subagent = subagent.then(|| json!({"id": "toolu_x", "label": null}));
        json!({
            "id": format!("e{seq}"), "sessionId": "s", "harness": "claude_code", "seq": seq,
            "ts": "2026-12-12T10:00:00Z", "turnId": null, "subagent": subagent, "payload": payload,
        })
        .to_string()
            + "\n"
    }

    fn log() -> String {
        [
            line(0, false, json!({"type": "user_message", "text": "fix it"})),
            line(1, false, json!({"type": "tool_call_started", "callId": "c1", "name": "Bash", "toolType": "shell", "input": {"command": "ls"}, "rawInput": null, "title": null})),
            line(2, true, json!({"type": "assistant_text", "text": "a subagent's words"})),
            line(3, false, json!({"type": "tool_call_completed", "callId": "c1", "result": {"text": "a.rs", "isError": false, "structured": null, "exitCode": 0, "durationMs": 3}})),
            "not json at all\n".to_string(),
            line(4, false, json!({"type": "assistant_text", "text": "Fixed. ééé", "block": null})),
            line(5, false, json!({"type": "turn_completed", "status": "success", "stopReason": "end_turn", "finalText": "Fixed.", "usage": null, "durationMs": 9})),
        ]
        .concat()
    }

    async fn read(log: &str, after: u64, limit: usize, max: usize, activity: bool) -> (Vec<TranscriptItem>, u64, bool) {
        page(Lines::new(log.as_bytes()), after, limit, max, activity).await.unwrap()
    }

    /// The drafting reader's quick filter matches the serde tags as written,
    /// so a renamed tag fails here rather than as "no prompt to draft from".
    #[tokio::test]
    async fn the_conversation_is_main_thread_prompts_and_replies() {
        let log = log()
            + &line(6, false, json!({"type": "user_message", "text": "  "}))
            + &line(7, true, json!({"type": "user_message", "text": "a subagent's prompt"}))
            + &line(8, false, json!({"type": "user_message", "text": "and the tests"}));
        let said = said(Lines::new(log.as_bytes())).await.unwrap();
        assert_eq!(
            said,
            vec![(true, "fix it".into()), (false, "Fixed. ééé".into()), (true, "and the tests".into())]
        );
    }

    #[tokio::test]
    async fn messages_skip_tools_and_subagents() {
        let (items, next, more) = read(&log(), 0, 20, 4000, false).await;
        let kinds: Vec<_> = items.iter().map(|i| (i.position, i.kind.as_str())).collect();
        assert_eq!(kinds, [(1, "user"), (6, "assistant")]);
        assert_eq!((next, more), (7, false), "the last page still says where the log ends");
    }

    #[tokio::test]
    async fn activity_adds_tools_and_the_turn_end() {
        let (items, _, _) = read(&log(), 0, 20, 4000, true).await;
        let kinds: Vec<_> = items.iter().map(|i| i.kind.as_str()).collect();
        assert_eq!(kinds, ["user", "tool_call", "tool_result", "assistant", "turn_end"]);
        assert_eq!(items[1].tool.as_deref(), Some("Bash"));
        assert_eq!(items[2].call_id.as_deref(), Some("c1"));
        assert_eq!(items[4].text, "success");
    }

    #[tokio::test]
    async fn pages_resume_from_the_cursor() {
        let (first, next, more) = read(&log(), 0, 2, 4000, true).await;
        assert_eq!(first.len(), 2);
        assert!(more);
        assert_eq!(next, 2);
        let (rest, next, more) = read(&log(), next, 20, 4000, true).await;
        assert_eq!(rest.iter().map(|i| i.position).collect::<Vec<_>>(), [4, 6, 7]);
        assert_eq!((next, more), (7, false));
        let (none, next, _) = read(&log(), next, 20, 4000, true).await;
        assert!(none.is_empty());
        assert_eq!(next, 7);
    }

    #[tokio::test]
    async fn long_items_are_cut_on_a_character() {
        let (items, _, _) = read(&log(), 5, 20, 8, false).await;
        assert_eq!(items[0].text, "Fixed. é");
        assert!(items[0].truncated);
        let (items, _, _) = read(&log(), 0, 1, 8, false).await;
        assert!(!items[0].truncated);
    }

    #[tokio::test]
    async fn a_half_written_line_waits_for_its_newline() {
        let mut log = log();
        log.push_str(&line(6, false, json!({"type": "user_message", "text": "more"})).trim_end().to_string());
        let (items, next, _) = read(&log, 0, 20, 4000, false).await;
        assert_eq!(items.len(), 2);
        assert_eq!(next, 7);
    }

    async fn tail_of(log: &str) -> Tail {
        tail(Lines::new(log.as_bytes())).await.unwrap()
    }

    #[tokio::test]
    async fn the_tail_names_the_last_turn() {
        assert_eq!(tail_of(&log()).await, Tail { position: 7, last_turn: Some("success".into()), settled: true });
        let stopped = log() + &line(9, false, json!({"type": "turn_completed", "status": "error", "stopReason": "interrupted", "finalText": null, "usage": null, "durationMs": 1}));
        assert_eq!(tail_of(&stopped).await.last_turn.as_deref(), Some("interrupted"));
        assert_eq!(tail_of("").await, Tail { position: 0, last_turn: None, settled: true });
    }

    /// The index reads `completed` a few git calls before the turn's end is
    /// logged; a wait landing there must not report the previous turn.
    #[tokio::test]
    async fn a_prompt_after_the_last_turn_end_is_unsettled() {
        let asked = log() + &line(7, false, json!({"type": "user_message", "text": "again"}));
        assert!(!tail_of(&asked).await.settled);
        assert!(!tail_of(&line(0, false, json!({"type": "user_message", "text": "first"}))).await.settled);
    }

    #[tokio::test]
    async fn an_append_cut_inside_a_character_waits_too() {
        let half = line(6, false, json!({"type": "user_message", "text": "日本"}));
        let cut = half.find('日').unwrap() + 1;
        let log = [log().as_bytes(), &half.as_bytes()[..cut]].concat();
        assert!(std::str::from_utf8(&log).is_err(), "the cut must split the character");
        let (items, next, _) = page(Lines::new(&log[..]), 0, 20, 4000, false).await.unwrap();
        assert_eq!((items.len(), next), (2, 7));
    }
}
