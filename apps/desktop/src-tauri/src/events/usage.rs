//! Token and cost accounting.
//!
//! The harnesses report disjoint things — Claude Code gives cost in USD, Codex
//! never does — so nearly every field is optional. Show cost only when [`Usage::cost_usd`] is set and a
//! context gauge only when [`Usage::context_window`] is set; neither is
//! universal.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::harness::Harness;

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "events.ts")]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    pub input_tokens: Option<u64>,
    pub output_tokens: Option<u64>,
    pub cached_input_tokens: Option<u64>,
    pub cache_write_tokens: Option<u64>,
    /// Broken out only by harnesses that report it separately; others fold
    /// thinking tokens into `output_tokens`.
    pub reasoning_tokens: Option<u64>,
    pub total_tokens: Option<u64>,
    pub cost_usd: Option<f64>,
    pub context_window: Option<ContextWindow>,
    pub model: Option<String>,
    /// Session-cumulative consumption, split by model. Empty on every harness
    /// and every event that doesn't report one. See [`ModelUsage`].
    #[serde(default)]
    pub per_model: Vec<ModelUsage>,
}

/// What one model has consumed **for the session so far** — cumulative and
/// monotonic across turns, not a per-turn figure. Per child, in practice: the
/// reading starts again from zero after a respawn, which [`spent_tokens`]
/// allows for.
///
/// That is the whole reason it is carried and persisted. [`Usage`]'s own counts
/// are the harness's per-turn sum over every main-thread message, which double
/// counts a context re-read once per tool call and so describes neither the turn
/// nor the context. Here a turn's real consumption is the difference between
/// consecutive readings.
///
/// Every field is optional and the harness's own map is left untyped upstream:
/// this rides `turn_completed`, and a `result` line that fails to parse strands
/// the session on `in_progress`. A shape we don't recognize must cost this
/// struct a field, never the line.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "events.ts")]
#[serde(rename_all = "camelCase")]
pub struct ModelUsage {
    /// The harness's own key — a dated id (`claude-haiku-4-5-20251001`), not the
    /// alias a session was started with.
    pub model: String,
    pub input_tokens: Option<u64>,
    pub output_tokens: Option<u64>,
    pub cached_input_tokens: Option<u64>,
    pub cache_write_tokens: Option<u64>,
    pub web_search_requests: Option<u64>,
    pub cost_usd: Option<f64>,
    /// This model's context window. Also what the composer's gauge measures
    /// against — see `context_window` in the Claude Code mapper.
    pub context_window: Option<u64>,
    pub max_output_tokens: Option<u64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "events.ts")]
#[serde(rename_all = "camelCase")]
pub struct ContextWindow {
    pub used_tokens: u64,
    pub max_tokens: u64,
}

/// Tokens a session has spent, read off its log: new input plus output, summed
/// over every `turn_completed` at or after `since`.
///
/// **Input read back from a cache is left out.** An agentic turn re-reads its
/// whole context once per tool call, so counting those reads reports the
/// context multiplied by the steps — the same inflation `result.usage` has as a
/// context reading.
///
/// `since` is the session's own `created`. A fork's log opens with a copy of
/// its parent's turns, and counted they would be spent twice; they are still
/// *read*, since a cumulative reading only means something against the one
/// before it.
///
/// Two shapes of turn. Where `per_model` is filled the reading is cumulative,
/// so a turn is the difference from the last one — and a reading *below* the
/// last is a new child counting from zero, measured after an effort respawn,
/// so it is taken whole. Everywhere else the turn's own counts are its spend.
/// A turn that reports neither adds nothing. Codex's thread total rides the
/// first shape, under one fixed key — see its mapper.
///
/// Lenient like every reader of the log: a line that will not parse is skipped.
pub fn spent_tokens(log: &str, since: &str) -> u64 {
    let mut total = 0u64;
    for_each_completed_turn(log, since, |turn| total += turn.fresh);
    total
}

/// One `turn_completed` as the activity readers see it.
pub(crate) struct CompletedTurn {
    pub at: Option<chrono::DateTime<chrono::Utc>>,
    /// What [`spent_tokens`] counts: new input, cache writes and output.
    pub fresh: u64,
    /// Input read back from cache, which the activity card and profile count
    /// and a session's own figure does not.
    pub cache_read: u64,
    pub duration_ms: Option<u64>,
}

/// Shares the spend calculation with the activity readers, keeping each turn's time and duration.
pub(crate) fn for_each_completed_turn(log: &str, since: &str, mut record: impl FnMut(CompletedTurn)) {
    #[derive(Deserialize)]
    struct Line {
        harness: Harness,
        ts: String,
        payload: Payload,
    }
    #[derive(Deserialize)]
    struct Payload {
        #[serde(rename = "type")]
        kind: String,
        usage: Option<Usage>,
        #[serde(rename = "durationMs")]
        duration_ms: Option<u64>,
    }

    let since = chrono::DateTime::parse_from_rfc3339(since).ok();
    let mut last = Readings::default();

    // Most of a log is tool output; the substring spares parsing it.
    for line in log.lines().filter(|l| l.contains("\"turn_completed\"")) {
        let Ok(Line { harness, ts, payload }) = serde_json::from_str::<Line>(line) else {
            continue;
        };
        if payload.kind != "turn_completed" {
            continue;
        }

        let (fresh, cache_read) = match payload.usage {
            Some(usage) => turn_spend(harness, usage, &mut last),
            None => (0, 0),
        };
        let at = chrono::DateTime::parse_from_rfc3339(&ts).ok();
        if matches!((since, at), (Some(since), Some(at)) if at < since) {
            continue;
        }
        record(CompletedTurn {
            at: at.map(|at| at.to_utc()),
            fresh,
            cache_read,
            duration_ms: payload.duration_ms,
        });
    }
}

/// The last cumulative reading per model, fresh and cache-read apart, since
/// each one counts up from zero again after a respawn on its own.
#[derive(Default)]
struct Readings {
    fresh: HashMap<String, u64>,
    cache_read: HashMap<String, u64>,
}

fn turn_spend(harness: Harness, usage: Usage, last: &mut Readings) -> (u64, u64) {
    if usage.per_model.is_empty() {
        let input = usage.input_tokens.unwrap_or(0);
        let cached = usage.cached_input_tokens.unwrap_or(0);
        // xAI counts cached input inside input, where the rest report it beside.
        let input = match harness {
            Harness::Grok => input.saturating_sub(cached),
            _ => input,
        };
        (fresh(Some(input), usage.cache_write_tokens, usage.output_tokens), cached)
    } else {
        usage.per_model.iter().fold((0, 0), |(spent, read), m| {
            let now = fresh(m.input_tokens, m.cache_write_tokens, m.output_tokens);
            let now_read = m.cached_input_tokens.unwrap_or(0);
            (
                spent + since_last(&mut last.fresh, &m.model, now),
                read + since_last(&mut last.cache_read, &m.model, now_read),
            )
        })
    }
}

/// A reading below the last is a new child counting from zero, so it is taken whole.
fn since_last(last: &mut HashMap<String, u64>, model: &str, now: u64) -> u64 {
    let before = last.insert(model.to_owned(), now).unwrap_or(0);
    if now >= before { now - before } else { now }
}

fn fresh(input: Option<u64>, cache_write: Option<u64>, output: Option<u64>) -> u64 {
    input.unwrap_or(0) + cache_write.unwrap_or(0) + output.unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn turn(harness: &str, ts: &str, usage: serde_json::Value) -> String {
        serde_json::json!({
            "id": "e", "sessionId": "s", "harness": harness, "seq": 1, "ts": ts,
            "turnId": null, "subagent": null,
            "payload": { "type": "turn_completed", "status": "success", "usage": usage },
        })
        .to_string()
    }

    fn model(name: &str, input: u64, write: u64, read: u64, output: u64) -> serde_json::Value {
        serde_json::json!({
            "model": name, "inputTokens": input, "cacheWriteTokens": write,
            "cachedInputTokens": read, "outputTokens": output,
        })
    }

    const START: &str = "2026-11-01T00:00:00Z";

    #[test]
    fn a_cumulative_reading_counts_only_what_it_added() {
        let log = [
            turn("claude_code", "2026-11-01T01:00:00Z", serde_json::json!({ "perModel": [model("opus", 10, 100, 9000, 50)] })),
            turn("claude_code", "2026-11-01T02:00:00Z", serde_json::json!({ "perModel": [model("opus", 15, 300, 50000, 85), model("haiku", 1, 0, 0, 4)] })),
        ]
        .join("\n");
        // 160, then 240 more on opus and 5 on a second model; no cache reads.
        assert_eq!(spent_tokens(&log, START), 405);
    }

    #[test]
    fn a_reading_below_the_last_is_a_new_child_and_counts_whole() {
        let log = [
            turn("claude_code", "2026-11-01T01:00:00Z", serde_json::json!({ "perModel": [model("opus", 0, 0, 0, 900)] })),
            turn("claude_code", "2026-11-01T02:00:00Z", serde_json::json!({ "perModel": [model("opus", 0, 0, 0, 200)] })),
        ]
        .join("\n");
        assert_eq!(spent_tokens(&log, START), 1100);
    }

    #[test]
    fn a_turn_without_per_model_spends_its_own_counts() {
        let log = [
            turn("fx", "2026-11-01T01:00:00Z", serde_json::json!({ "inputTokens": 100, "cacheWriteTokens": 20, "cachedInputTokens": 5000, "outputTokens": 30 })),
            // grok's input already holds its cached share.
            turn("grok", "2026-11-01T02:00:00Z", serde_json::json!({ "inputTokens": 1000, "cachedInputTokens": 900, "outputTokens": 10 })),
            // A turn closed with a context reading and no counts spends nothing.
            turn("codex", "2026-11-01T03:00:00Z", serde_json::json!({ "contextWindow": { "usedTokens": 5, "maxTokens": 10 } })),
        ]
        .join("\n");
        assert_eq!(spent_tokens(&log, START), 150 + 110);
    }

    #[test]
    fn a_forks_copied_turns_are_read_and_not_counted() {
        let log = [
            turn("claude_code", "2026-10-31T23:00:00Z", serde_json::json!({ "perModel": [model("opus", 0, 0, 0, 500)] })),
            turn("claude_code", "2026-11-01T01:00:00Z", serde_json::json!({ "perModel": [model("opus", 0, 0, 0, 800)] })),
        ]
        .join("\n");
        assert_eq!(spent_tokens(&log, START), 300);
    }

    #[test]
    fn activity_uses_utc_dates_and_ignores_copied_turn_durations() {
        let log = [
            r#"{"harness":"claude_code","ts":"2026-10-30T00:00:00Z","payload":{"type":"turn_completed","durationMs":9000}}"#.to_string(),
            turn("claude_code", "2026-11-02T00:30:00+01:00", serde_json::json!({ "outputTokens": 12 })),
            r#"{"harness":"claude_code","ts":"2026-11-02T12:00:00Z","payload":{"type":"turn_completed","durationMs":4200}}"#.to_string(),
        ].join("\n");

        let mut activity = Vec::new();
        for_each_completed_turn(&log, START, |turn| {
            activity.push((turn.at.map(|at| at.date_naive().to_string()), turn.fresh, turn.duration_ms));
        });
        assert_eq!(activity, [
            (Some("2026-11-01".to_string()), 12, None),
            (Some("2026-11-02".to_string()), 0, Some(4200)),
        ]);
    }

    #[test]
    fn cache_reads_are_reported_beside_the_spend() {
        let log = [
            turn("claude_code", "2026-11-01T01:00:00Z", serde_json::json!({ "perModel": [model("opus", 10, 100, 9000, 50)] })),
            turn("claude_code", "2026-11-01T02:00:00Z", serde_json::json!({ "perModel": [model("opus", 15, 300, 50000, 85)] })),
            turn("grok", "2026-11-01T03:00:00Z", serde_json::json!({ "inputTokens": 1000, "cachedInputTokens": 900, "outputTokens": 10 })),
        ]
        .join("\n");
        let mut reads = Vec::new();
        for_each_completed_turn(&log, START, |turn| reads.push((turn.fresh, turn.cache_read)));
        assert_eq!(reads, [(160, 9000), (240, 41000), (110, 900)]);
    }

    #[test]
    fn a_line_that_will_not_parse_costs_only_itself() {
        let log = format!(
            "{}\n{{\"payload\":{{\"type\":\"turn_completed\"}},\"harness\":7}}\nnot json \"turn_completed\"",
            turn("fx", "2026-11-01T01:00:00Z", serde_json::json!({ "outputTokens": 7 })),
        );
        assert_eq!(spent_tokens(&log, START), 7);
    }
}
