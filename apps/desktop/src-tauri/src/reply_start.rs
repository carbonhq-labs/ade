//! When each streamed reply began, written onto its committed `assistant_text`
//! (#284). An Atom chat stamps a reply with this one time while it streams,
//! once it commits and on replay, so a time line never moves between the three.
//! A reply's own `ts` is when it committed, seconds later, and the stream that
//! knew better is never persisted.

use std::collections::HashMap;
use std::sync::Mutex;

use crate::events::{AgentEvent, AgentEventPayload, BlockRef, BlockType, DeltaEvent};

/// Open text blocks per session: the `ts` of the `block_start` each opened with.
static OPEN: Mutex<Option<HashMap<(String, BlockRef), String>>> = Mutex::new(None);

/// Records a main-thread text block opening, and stamps the reply it streamed
/// with that block's `ts`. Every harness's events pass through here on their
/// way out, so one rule covers each that streams; a reply nothing streamed
/// keeps `started_at` empty and is read by its own `ts`.
pub fn stamp(session_id: &str, event: &mut AgentEvent) {
    let mut open = OPEN.lock().unwrap();
    match &mut event.payload {
        AgentEventPayload::Delta(DeltaEvent::BlockStart { block, block_type: BlockType::Text }) if event.subagent.is_none() => {
            open.get_or_insert_with(HashMap::new).insert((session_id.to_string(), block.clone()), event.ts.clone());
        }
        AgentEventPayload::AssistantText { block: Some(block), started_at, .. } => {
            let opened = open.as_mut().and_then(|m| m.remove(&(session_id.to_string(), block.clone())));
            if started_at.is_none() {
                *started_at = opened;
            }
        }
        // A block an interrupt cut off never commits; the turn's end drops it.
        AgentEventPayload::TurnCompleted { .. } if event.subagent.is_none() => {
            if let Some(m) = open.as_mut() {
                m.retain(|(session, _), _| session != session_id);
            }
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::harness::Harness;

    fn event(ts: &str, payload: AgentEventPayload) -> AgentEvent {
        let mut event = AgentEvent::mint("s-reply-start".into(), Harness::ClaudeCode, 0, None, None, payload);
        event.ts = ts.into();
        event
    }

    fn block(index: u32) -> BlockRef {
        BlockRef { message_id: "m".into(), index }
    }

    fn reply(block: Option<BlockRef>) -> AgentEventPayload {
        AgentEventPayload::AssistantText { block, text: "hi".into(), started_at: None }
    }

    fn started_at(event: &AgentEvent) -> Option<&str> {
        match &event.payload {
            AgentEventPayload::AssistantText { started_at, .. } => started_at.as_deref(),
            _ => None,
        }
    }

    #[test]
    fn a_streamed_reply_carries_its_block_start_time() {
        let mut start = event("2026-12-06T09:59:50Z", AgentEventPayload::Delta(DeltaEvent::BlockStart { block: block(0), block_type: BlockType::Text }));
        stamp("s1", &mut start);
        let mut committed = event("2026-12-06T10:00:10Z", reply(Some(block(0))));
        stamp("s1", &mut committed);
        assert_eq!(started_at(&committed), Some("2026-12-06T09:59:50Z"));
    }

    #[test]
    fn an_unstreamed_reply_and_another_sessions_block_stay_empty() {
        let mut start = event("2026-12-06T09:59:50Z", AgentEventPayload::Delta(DeltaEvent::BlockStart { block: block(1), block_type: BlockType::Text }));
        stamp("s2", &mut start);
        let mut elsewhere = event("2026-12-06T10:00:10Z", reply(Some(block(1))));
        stamp("s3", &mut elsewhere);
        assert_eq!(started_at(&elsewhere), None);
        let mut plain = event("2026-12-06T10:00:10Z", reply(None));
        stamp("s2", &mut plain);
        assert_eq!(started_at(&plain), None);
    }

    #[test]
    fn a_thinking_block_is_not_a_reply() {
        let mut start = event("2026-12-06T09:59:50Z", AgentEventPayload::Delta(DeltaEvent::BlockStart { block: block(2), block_type: BlockType::Thinking }));
        stamp("s4", &mut start);
        let mut committed = event("2026-12-06T10:00:10Z", reply(Some(block(2))));
        stamp("s4", &mut committed);
        assert_eq!(started_at(&committed), None);
    }
}
