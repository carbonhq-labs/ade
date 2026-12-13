use std::{collections::BTreeMap, io::ErrorKind, path::Path};

use anyhow::Context;
use serde::Serialize;
use ts_rs::TS;

use crate::{events::usage::for_each_completed_turn, store, token_ledger, Fail};

#[derive(Default, Serialize, TS)]
#[ts(export, export_to = "ProfileUsage.ts")]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProfileUsage {
    lifetime_tokens: u64,
    undated_tokens: u64,
    longest_turn_ms: Option<u64>,
    daily_tokens: Vec<(String, u64)>,
    hourly_tokens: Vec<(i64, u64)>,
    session_starts: Vec<String>,
    /// See [`token_ledger::TokenActivity::reads_agent_records`].
    reads_agent_records: bool,
}

/// Tokens come from the machine-wide ledger (see [`token_ledger`]); the
/// longest turn from Carbon's own logs, the only place a turn's length is kept.
pub(crate) async fn profile_usage() -> Result<ProfileUsage, Fail> {
    let activity = token_ledger::token_activity().await?;
    let items = store::cached_index().await?;
    let dir = store::get_sessions_dir().await?;
    let atoms = store::get_home_app_dir().await?.join("atoms");
    let session_starts = items.iter()
        .filter(|item| !Path::new(&item.project_path).starts_with(&atoms))
        .map(|item| item.created.clone())
        .collect();
    let longest_turn_ms = tokio::task::spawn_blocking(move || -> anyhow::Result<Option<u64>> {
        let mut longest = None;
        for item in items.iter() {
            match std::fs::read_to_string(dir.join(format!("{}.jsonl", item.session_id))) {
                Ok(log) => for_each_completed_turn(&log, &item.created, |turn| longest = longest.max(turn.duration_ms)),
                Err(error) if error.kind() == ErrorKind::NotFound => {}
                Err(error) => return Err(error).context("could not read recorded turns"),
            }
        }
        Ok(longest)
    })
    .await
    .context("could not summarize recorded turns")??;

    Ok(summarize(activity, longest_turn_ms, session_starts))
}

/// Keep hours for the reader's local calendar alongside the UTC streak days.
fn summarize(activity: token_ledger::TokenActivity, longest_turn_ms: Option<u64>, session_starts: Vec<String>) -> ProfileUsage {
    let mut daily = BTreeMap::new();
    let mut hourly = BTreeMap::new();
    for (hour, tokens) in activity.by_cwd.iter().flat_map(|c| c.hours.iter()) {
        if let Some(day) = chrono::DateTime::from_timestamp(hour * 3600, 0) {
            *daily.entry(day.date_naive()).or_insert(0) += tokens;
            *hourly.entry(*hour).or_insert(0) += tokens;
        }
    }
    ProfileUsage {
        lifetime_tokens: daily.values().sum::<u64>() + activity.undated,
        undated_tokens: activity.undated,
        longest_turn_ms,
        daily_tokens: daily.into_iter().map(|(day, tokens)| (day.to_string(), tokens)).collect(),
        hourly_tokens: hourly.into_iter().collect(),
        session_starts,
        reads_agent_records: activity.reads_agent_records,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use token_ledger::{CwdTokens, TokenActivity};

    #[test]
    fn combines_projects_by_hour_without_putting_undated_tokens_on_the_calendar() {
        let activity = TokenActivity {
            by_cwd: vec![
                CwdTokens { cwd: "/a".into(), hours: vec![(22, 5), (23, 8)] },
                CwdTokens { cwd: "/b".into(), hours: vec![(23, 7), (24, 3)] },
            ],
            undated: 4,
            reads_agent_records: true,
        };
        let usage = summarize(activity, None, vec![]);
        assert_eq!(usage.hourly_tokens, [(22, 5), (23, 15), (24, 3)]);
        assert_eq!(usage.daily_tokens, [("1970-01-01".into(), 20), ("1970-01-02".into(), 3)]);
        assert_eq!(usage.lifetime_tokens, 27);
    }
}
