//! `carbon pr watch`: a session watching its own pull request, woken with a new
//! turn through its durable inbox when the PR needs it — a check failed, the
//! required checks passed, a review or comment landed, it became conflicting,
//! or no checks reported after a push.
//!
//! One sweep for every watch on the server, never one poll per session. A repo
//! costs one marks read per sweep, the same query and the same cached answer the
//! sidebar's poll uses ([`github::shared_marks`]), and a watched PR costs a
//! detail read only when its marks moved, while its checks are still running, or
//! every ten quiet minutes. That keeps watches inside the one GitHub budget every
//! agent's own `gh` spends too.
//!
//! The watch is the agent's: only a caller the kernel shows running under the
//! session's agent may set one, never a subagent or a hidden crew child, whose
//! parent owns the PR. It ends on merge, on close (with one last wake), when the
//! session settles or goes, on `carbon pr unwatch`, and after
//! [`COMMENT_WAKE_LIMIT`] comment-only wakes in a row, so two bots answering each
//! other cannot loop.

use crate::{
    events::{AgentEventPayload, ToolType},
    github::{self, CheckState, Remark, WatchedCheck, WatchedPr},
    session::manager,
    store,
};
use anyhow::{bail, Context, Result};
use carbon_proto::{PrRequest, Response};
use chrono::{DateTime, SecondsFormat, Utc};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::LazyLock,
    time::Duration,
};
use tokio::sync::Mutex;

/// Checks take minutes, and a faster sweep only spends the shared budget.
const SWEEP: Duration = Duration::from_secs(120);
/// How long a pushed head may go without any check before the agent is told.
const NO_CHECKS_AFTER: chrono::Duration = chrono::Duration::minutes(15);
/// A quiet PR is still read this often, since check runs finishing do not move its marks.
const QUIET_REREAD: chrono::Duration = chrono::Duration::minutes(10);
/// Comment-only wakes in a row before the watch stops itself.
pub(crate) const COMMENT_WAKE_LIMIT: u32 = 5;
/// Failed reads in a row, over at least [`FAILING_FOR`], before the watch gives
/// up and says so. Time as well as count, since a rate-limited hour or a laptop
/// offline fails every watch on the server at once, and waking them all to poll
/// `gh` themselves would spend the same budget.
const READ_FAILURE_LIMIT: u32 = 8;
const FAILING_FOR: chrono::Duration = chrono::Duration::hours(1);
const LISTED: usize = 10;
const SNIPPET: usize = 200;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Watch {
    pub id: String,
    pub session_id: String,
    /// Where `gh` runs for this watch: the session's checkout.
    pub cwd: String,
    /// `owner/name`, the key reads are shared on.
    pub repo: String,
    pub number: u64,
    pub url: String,
    pub base_branch: String,
    pub started_at: String,
    #[serde(flatten)]
    pub seen: Seen,
    /// Wakes sent so far, which numbers the next one's inbox identity.
    #[serde(default)]
    pub wakes: u64,
    /// A wake written here before the inbox is asked, so a crash between the two
    /// resends the same message under the same identity rather than a new one.
    #[serde(default)]
    pub pending: Option<PendingWake>,
    /// The pending wake is the last: the watch goes once it is delivered.
    #[serde(default)]
    pub ending: bool,
    /// What the last marks read said about this PR, to tell a moved one from a still one.
    #[serde(default)]
    pub fingerprint: Option<String>,
    #[serde(default)]
    pub read_at: Option<String>,
    /// Checks still running or mergeability still unknown at the last read.
    #[serde(default)]
    pub in_flight: bool,
    #[serde(default)]
    pub failures: u32,
    #[serde(default)]
    pub failing_since: Option<String>,
}

/// What the agent has already been told, the evaluator's whole state.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Seen {
    pub head_sha: String,
    #[serde(default)]
    pub failed_checks: Vec<String>,
    #[serde(default)]
    pub passed: bool,
    #[serde(default)]
    pub passed_checks: Vec<String>,
    /// Set on a head with no checks yet; cleared once one reports or the agent is told.
    #[serde(default)]
    pub checks_awaited_since: Option<String>,
    /// The newest remark's publish time, `""` before any, with every id near it.
    pub remarks_through: String,
    #[serde(default)]
    pub remark_ids: Vec<String>,
    #[serde(default)]
    pub conflicting: bool,
    #[serde(default)]
    pub comment_wakes: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub(crate) struct PendingWake {
    pub id: String,
    pub prompt: String,
}

#[derive(Default, Serialize, Deserialize)]
struct WatchFile {
    #[serde(default)]
    watches: Vec<Watch>,
}

/// One writer per process, and a server holds its home alone (`serve.lock`).
static LOCK: LazyLock<Mutex<()>> = LazyLock::new(|| Mutex::new(()));

async fn path() -> Result<PathBuf> {
    Ok(store::get_home_app_dir().await?.join("pr-watches.json"))
}

async fn load() -> Result<Vec<Watch>> {
    Ok(store::read_json::<WatchFile>(&path().await?).await?.watches)
}

async fn save(watches: Vec<Watch>) -> Result<()> {
    let bytes = serde_json::to_vec_pretty(&WatchFile { watches })?;
    store::write_atomic(&path().await?, bytes).await
}

/// Applies `edit` to the saved list under the lock, and answers what it returns.
async fn edit<T>(edit: impl FnOnce(&mut Vec<Watch>) -> T) -> Result<T> {
    let _guard = LOCK.lock().await;
    let mut watches = load().await?;
    let answer = edit(&mut watches);
    save(watches).await?;
    Ok(answer)
}

fn stamp(at: DateTime<Utc>) -> String {
    at.to_rfc3339_opts(SecondsFormat::Secs, true)
}

fn parse(at: &str) -> Option<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(at).ok().map(|t| t.with_timezone(&Utc))
}

// ── the evaluator ─────────────────────────────────────────────────────────────

#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Change {
    ChecksFailed(Vec<(String, Option<String>)>),
    ChecksPassed { count: usize, required: bool },
    Remarks(Vec<Remark>),
    NoChecks { minutes: i64 },
    Conflicting,
}

#[derive(Debug)]
pub(crate) struct Report {
    pub changes: Vec<Change>,
    pub next: Seen,
    pub exhausted: bool,
}

fn failed(state: CheckState) -> bool {
    matches!(state, CheckState::Failure | CheckState::Cancelled)
}

/// The checks worth judging: a cancelled run beside another of the same name is
/// a duplicate a concurrency group cancelled, nothing the agent could fix.
fn live_checks(pr: &WatchedPr) -> Vec<&WatchedCheck> {
    pr.checks
        .iter()
        .filter(|c| {
            c.state != CheckState::Cancelled
                || !pr.checks.iter().any(|o| o.name == c.name && o.state != CheckState::Cancelled)
        })
        .collect()
}

/// What changed since `seen`, and what has been told once the agent hears it.
/// Pure: every read and every clock is the caller's.
pub(crate) fn evaluate(seen: &Seen, pr: &WatchedPr, now: DateTime<Utc>) -> Report {
    let mut changes = Vec::new();
    let head = if pr.head_sha.is_empty() { seen.head_sha.clone() } else { pr.head_sha.clone() };
    let moved = head != seen.head_sha;

    let (mut failed_checks, mut passed, mut passed_checks) = match moved {
        true => (Vec::new(), false, Vec::new()),
        false => (seen.failed_checks.clone(), seen.passed, seen.passed_checks.clone()),
    };
    let checks = live_checks(pr);
    if !checks.is_empty() {
        let failing: Vec<_> = checks.iter().filter(|c| failed(c.state)).collect();
        let newly: Vec<_> = failing
            .iter()
            .filter(|c| !failed_checks.contains(&c.name))
            .map(|c| (c.name.clone(), c.url.clone()))
            .collect();
        if !newly.is_empty() {
            changes.push(Change::ChecksFailed(newly));
        }
        failed_checks = failing.iter().map(|c| c.name.clone()).collect();

        let required: Vec<_> = checks.iter().filter(|c| c.required).copied().collect();
        let gate: Vec<_> = if required.is_empty() { checks.clone() } else { required.clone() };
        let passed_now = gate.iter().all(|c| c.state != CheckState::Pending && !failed(c.state));
        let names: Vec<String> = gate.iter().map(|c| c.name.clone()).collect();
        // A required check can register after the others passed; that is news again.
        let grew = !required.is_empty() && names.iter().any(|n| !passed_checks.contains(n));
        if passed_now && (!passed || grew) {
            changes.push(Change::ChecksPassed { count: gate.len(), required: !required.is_empty() });
        }
        passed = passed_now;
        passed_checks = if passed_now { names } else { Vec::new() };
    }

    let mut awaited = if moved { Some(stamp(now)) } else { seen.checks_awaited_since.clone() };
    if !pr.checks.is_empty() {
        awaited = None;
    } else if let Some(since) = awaited.as_deref().and_then(parse) {
        if now - since >= NO_CHECKS_AFTER {
            changes.push(Change::NoChecks { minutes: (now - since).num_minutes() });
            awaited = None;
        }
    }

    let floor = parse(&seen.remarks_through).map(|t| t - REMARK_WINDOW);
    let fresh: Vec<Remark> = pr
        .remarks
        .iter()
        .filter(|r| {
            let recent = match (floor, parse(&r.at)) {
                (None, _) => true,
                (Some(floor), Some(at)) => at > floor,
                (Some(_), None) => false,
            };
            recent && !seen.remark_ids.contains(&r.id) && !r.author.eq_ignore_ascii_case(&pr.viewer)
        })
        .cloned()
        .collect();
    let (remarks_through, remark_ids) = watermark(&pr.remarks, &seen.remarks_through);
    if !fresh.is_empty() {
        changes.push(Change::Remarks(fresh));
    }

    // A conflict a push did not resolve is news for the new head.
    let told = !moved && seen.conflicting;
    if pr.mergeable == "CONFLICTING" && !told {
        changes.push(Change::Conflicting);
    }
    // `UNKNOWN` is GitHub still working it out after a push: only a clean answer clears it.
    let conflicting = match pr.mergeable.as_str() {
        "CONFLICTING" => true,
        "MERGEABLE" => false,
        _ => told,
    };

    let comments_only = !changes.is_empty() && changes.iter().all(|c| matches!(c, Change::Remarks(_)));
    let progress = moved || (!changes.is_empty() && !comments_only);
    let comment_wakes = if progress { 0 } else { seen.comment_wakes } + u32::from(comments_only);
    Report {
        exhausted: comments_only && comment_wakes >= COMMENT_WAKE_LIMIT,
        changes,
        next: Seen {
            head_sha: head,
            failed_checks,
            passed,
            passed_checks,
            checks_awaited_since: awaited,
            remarks_through,
            remark_ids,
            conflicting,
            comment_wakes,
        },
    }
}

/// Remarks published this close to the watermark are told apart by id: GitHub
/// stamps to the second, and its own stamps disagree by a second or so.
const REMARK_WINDOW: chrono::Duration = chrono::Duration::minutes(2);

/// The newest publish time on the PR, never moving back, and every remark id
/// within [`REMARK_WINDOW`] of it. Everything on the PR counts as told once
/// evaluated: fresh ones are told now, older ones already were, the viewer's never wake.
fn watermark(remarks: &[Remark], prior: &str) -> (String, Vec<String>) {
    let newest = remarks.iter().filter_map(|r| parse(&r.at)).chain(parse(prior)).max();
    let Some(newest) = newest else { return (prior.to_owned(), Vec::new()) };
    let ids = remarks
        .iter()
        .filter(|r| parse(&r.at).is_some_and(|at| at > newest - REMARK_WINDOW))
        .map(|r| r.id.clone())
        .collect();
    (stamp(newest), ids)
}

/// What a new watch starts from: everything on the PR now counts as told, so
/// only what lands after it wakes the agent. The answer to `watch` says what that was.
pub(crate) fn seed(pr: &WatchedPr, now: DateTime<Utc>) -> Seen {
    // The watermark comes off GitHub's own stamps, never this server's clock, so
    // a clock running ahead cannot swallow the first comments.
    let (remarks_through, remark_ids) = watermark(&pr.remarks, "");
    let mut seen = Seen { head_sha: pr.head_sha.clone(), remarks_through, remark_ids, ..Seen::default() };
    // Evaluated against an empty past, then the changes are dropped: the agent
    // reads them in the answer instead of a wake.
    let blank = Seen { head_sha: pr.head_sha.clone(), remarks_through: String::new(), ..Seen::default() };
    let report = evaluate(&blank, pr, now);
    seen.failed_checks = report.next.failed_checks;
    seen.passed = report.next.passed;
    seen.passed_checks = report.next.passed_checks;
    seen.conflicting = report.next.conflicting;
    seen.checks_awaited_since = pr.checks.is_empty().then(|| stamp(now));
    seen
}

// ── the words ─────────────────────────────────────────────────────────────────

fn snippet(body: &str) -> String {
    let mut text = String::new();
    let mut rest = body;
    // HTML comments are bots' bookkeeping, never something said.
    while let Some(start) = rest.find("<!--") {
        text.push_str(&rest[..start]);
        text.push(' ');
        rest = rest[start..].find("-->").map_or("", |end| &rest[start + end + 3..]);
    }
    text.push_str(rest);
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if text.chars().count() <= SNIPPET {
        return text;
    }
    let cut: String = text.chars().take(SNIPPET - 3).collect();
    format!("{cut}...")
}

fn listed<T>(items: &[T], line: impl Fn(&T) -> String) -> Vec<String> {
    let mut lines: Vec<String> = items.iter().take(LISTED).map(line).collect();
    if items.len() > LISTED {
        lines.push(format!("  - and {} more", items.len() - LISTED));
    }
    lines
}

fn short(sha: &str) -> String {
    match sha.get(..7) {
        Some(s) => format!(" on {s}"),
        None => String::new(),
    }
}

fn change_lines(change: &Change, base: &str, head: &str) -> Vec<String> {
    let on = short(head);
    match change {
        Change::ChecksFailed(failed) => {
            let mut lines = vec![format!("- Checks failed{on}:")];
            lines.extend(listed(failed, |(name, url)| match url {
                Some(url) => format!("  - {name} {url}"),
                None => format!("  - {name}"),
            }));
            lines
        }
        Change::ChecksPassed { count, required } => {
            let which = if *required { "required " } else { "" };
            let noun = if *count == 1 { "check" } else { "checks" };
            vec![format!("- All {count} {which}{noun} passed{on}.")]
        }
        Change::Remarks(remarks) => {
            let noun = if remarks.len() == 1 { "comment" } else { "comments" };
            let mut lines = vec![format!("- {} new {noun}:", remarks.len())];
            lines.extend(listed(remarks, |r| {
                let author = if r.author.is_empty() { "someone" } else { &r.author };
                let at = r.path.as_ref().map(|p| format!(" on {p}")).unwrap_or_default();
                let body = snippet(&r.body);
                let said = match (body.is_empty(), &r.review_state) {
                    (false, _) => format!("\"{body}\""),
                    (true, Some(state)) => state.to_lowercase().replace('_', " "),
                    (true, None) => "reviewed".into(),
                };
                format!("  - {author}{at}: {said} {}", r.url).trim_end().to_owned()
            }));
            lines
        }
        Change::NoChecks { minutes } => vec![format!(
            "- No checks have reported{on} after {minutes} minutes. None may be configured to run on this change."
        )],
        Change::Conflicting => vec![format!("- The branch now conflicts with {base}.")],
    }
}

fn header(watch: &Watch) -> String {
    format!("[Carbon is watching pull request #{} for you: {}]", watch.number, watch.url)
}

/// The prompt a wake carries.
pub(crate) fn wake_text(watch: &Watch, report: &Report) -> String {
    let mut lines = vec![header(watch), String::new()];
    for change in &report.changes {
        lines.extend(change_lines(change, &watch.base_branch, &report.next.head_sha));
    }
    lines.push(String::new());
    lines.push(if report.exhausted {
        format!(
            "Carbon stopped watching after {COMMENT_WAKE_LIMIT} comment-only updates in a row, so two bots cannot keep waking each other. Run `carbon pr watch {}` to watch it again.",
            watch.number
        )
    } else {
        "Look into each item and act on it as your task requires. A wake is not a merge decision: check readiness yourself. End your turn when you are done, and Carbon wakes you on the next change. The watch stays on until the PR merges or closes, including after you hand back to the user, so do not run `carbon pr watch` again, and run `carbon pr unwatch` only if the user asks you to stop.".into()
    });
    lines.join("\n")
}

fn closed_text(watch: &Watch) -> String {
    format!(
        "{}\n\nPull request #{} was closed without merging, so Carbon stopped watching it. Run `carbon pr watch {}` if it reopens.",
        header(watch), watch.number, watch.number
    )
}

fn gave_up_text(watch: &Watch, why: &str) -> String {
    format!(
        "{}\n\nCarbon stopped watching pull request #{}: it could not read it from GitHub for over an hour. The last error was: {why}\nCheck it yourself, and run `carbon pr watch {}` to watch it again.",
        header(watch), watch.number, watch.number
    )
}

/// What `carbon pr watch` answers: the state the watch starts from, so the agent
/// handles what is already there instead of waiting for a wake that never comes.
fn started_text(watch: &Watch, pr: &WatchedPr, already: bool) -> String {
    let mut lines = vec![if already {
        format!("Already watching pull request #{} ({}).", watch.number, watch.url)
    } else {
        format!("Watching pull request #{} ({}).", watch.number, watch.url)
    }];
    let checks = live_checks(pr);
    let running = checks.iter().filter(|c| c.state == CheckState::Pending).count();
    let failing: Vec<_> = checks.iter().filter(|c| failed(c.state)).map(|c| c.name.as_str()).collect();
    lines.push(match (checks.len(), running, failing.is_empty()) {
        (0, _, _) => "Checks: none have reported yet.".into(),
        (n, 0, true) => format!("Checks: all {n} passed."),
        (n, r, true) => format!("Checks: {r} of {n} still running, none failed."),
        (n, _, false) => format!("Checks: {} of {n} failed: {}.", failing.len(), failing.join(", ")),
    });
    if pr.mergeable == "CONFLICTING" {
        lines.push(format!("The branch conflicts with {}.", pr.base_branch));
    }
    let others = pr.remarks.iter().filter(|r| !r.author.eq_ignore_ascii_case(&pr.viewer)).count();
    if others > 0 {
        lines.push(format!("{others} existing comments or reviews do not wake you: read them now if they need an answer."));
    }
    lines.push("End your turn now. Carbon wakes you with a new turn when a check fails, the required checks pass, a review or comment lands, the branch conflicts, or no checks report after a push. The watch ends when the PR merges or closes, or when this session settles.".into());
    lines.join("\n")
}

// ── the requests ──────────────────────────────────────────────────────────────

fn summary(watch: &Watch) -> serde_json::Value {
    serde_json::json!({
        "number": watch.number,
        "url": watch.url,
        "repo": watch.repo,
        "startedAt": watch.started_at,
        "wakes": watch.wakes,
        "commentWakesInARow": watch.seen.comment_wakes,
    })
}

fn answer(text: String, watches: &[Watch]) -> Response {
    Response::Pr {
        text,
        data: serde_json::json!({ "watches": watches.iter().map(summary).collect::<Vec<_>>() }),
    }
}

/// Answers `carbon pr`.
pub(crate) async fn request(request: PrRequest) -> Result<Response> {
    match request {
        PrRequest::Watch { session_id, number } => watch(&session_id, number).await,
        PrRequest::Unwatch { session_id, number } => {
            verify(&session_id).await?;
            let (removed, left) = edit(|watches| {
                let (removed, kept): (Vec<Watch>, Vec<Watch>) = std::mem::take(watches)
                    .into_iter()
                    .partition(|w| w.session_id == session_id && number.is_none_or(|n| n == w.number));
                *watches = kept;
                let left: Vec<Watch> = watches.iter().filter(|w| w.session_id == session_id).cloned().collect();
                (removed, left)
            })
            .await?;
            for watch in &removed {
                cancel_wakes(watch).await;
            }
            let gone = removed.len();
            let text = match (gone, number) {
                (0, Some(n)) => format!("This session was not watching pull request #{n}."),
                (0, None) => "This session was not watching any pull request.".into(),
                (_, Some(n)) => format!("Stopped watching pull request #{n}."),
                (n, None) => format!("Stopped {n} watch{}.", if n == 1 { "" } else { "es" }),
            };
            Ok(answer(text, &left))
        }
        PrRequest::List { session_id } => {
            let mine: Vec<Watch> = load().await?.into_iter().filter(|w| w.session_id == session_id).collect();
            let text = match mine.is_empty() {
                true => "This session is watching no pull request.".into(),
                false => mine
                    .iter()
                    .map(|w| format!("#{}  {}  {} wakes", w.number, w.url, w.wakes))
                    .collect::<Vec<_>>()
                    .join("\n"),
            };
            Ok(answer(text, &mine))
        }
    }
}

/// Withdraws every wake of `watch` the inbox holds and has not yet submitted, so
/// a stopped watch opens no turn saying it is still on. One already submitted stays.
async fn cancel_wakes(watch: &Watch) {
    for n in 1..=watch.wakes {
        let reference = carbon_proto::DeliveryRef {
            session_id: watch.session_id.clone(),
            message_id: format!("pr-watch-{}-{n}", watch.id),
        };
        let _ = crate::orchestration::inbox::status(reference, true).await;
    }
}

/// The caller must be the session's own agent, as the kernel says.
async fn verify(session_id: &str) -> Result<()> {
    if crate::peer::verified_session(Some(session_id)).await.is_none() {
        bail!("`carbon pr` runs only inside the session it acts for: run it from that session's agent, not a terminal or another session");
    }
    Ok(())
}

async fn watch(session_id: &str, number: Option<u64>) -> Result<Response> {
    verify(session_id).await?;
    let item = store::get_session_index_item(session_id).await?.with_context(|| format!("no session {session_id}"))?;
    if item.hidden {
        bail!("a hidden crew session cannot watch a pull request: the session that started you owns it. Finish your task and report back instead");
    }
    if item.archived {
        bail!("this session is settled, so it cannot watch a pull request");
    }
    if called_from_subagent(session_id).await {
        bail!("a subagent cannot watch a pull request: its parent agent owns it. Finish your task and report back instead");
    }
    let cwd = item.cwd.clone();
    let repo = github::repo_of(&cwd).await.map_err(anyhow::Error::msg)?;
    let number = match number {
        Some(n) => n,
        None => {
            let branch = crate::git::current_branch(&cwd)
                .await
                .context("this checkout is on no branch: name the pull request, as in `carbon pr watch 12`")?;
            let marks = github::shared_marks(&cwd, Duration::from_secs(30)).await.map_err(anyhow::Error::msg)?;
            marks
                .iter()
                .find(|m| m.state == github::PrMarkState::Open && m.head_ref_name == branch)
                .map(|m| m.number)
                .with_context(|| format!("no open pull request from {branch}: open one first, or name it, as in `carbon pr watch 12`"))?
        }
    };
    let pr = github::watched_pr(&cwd, number).await.map_err(anyhow::Error::msg)?;
    if pr.state != "OPEN" {
        bail!("pull request #{number} is {}, so there is nothing to watch", pr.state.to_lowercase());
    }
    let now = Utc::now();
    let fresh = Watch {
        id: uuid::Uuid::now_v7().to_string(),
        session_id: session_id.to_owned(),
        cwd,
        repo: repo.clone(),
        number,
        url: pr.url.clone(),
        base_branch: pr.base_branch.clone(),
        started_at: stamp(now),
        seen: seed(&pr, now),
        wakes: 0,
        pending: None,
        ending: false,
        fingerprint: None,
        read_at: Some(stamp(now)),
        in_flight: in_flight(&pr),
        failures: 0,
        failing_since: None,
    };
    let (watch, already, mine) = edit(|watches| {
        let existing = watches
            .iter()
            .find(|w| w.session_id == session_id && w.repo == repo && w.number == number && !w.ending)
            .cloned();
        let already = existing.is_some();
        let watch = existing.unwrap_or_else(|| {
            watches.push(fresh.clone());
            fresh
        });
        let mine: Vec<Watch> = watches.iter().filter(|w| w.session_id == session_id).cloned().collect();
        (watch, already, mine)
    })
    .await?;
    Ok(answer(started_text(&watch, &pr, already), &mine))
}

fn in_flight(pr: &WatchedPr) -> bool {
    pr.mergeable == "UNKNOWN" || pr.checks.iter().any(|c| c.state == CheckState::Pending)
}

/// Claude Code hands a subagent's shell the main agent's environment whole (seen on
/// v2.1.346), so only the log tells them apart: the open shell call running this
/// command carries the subagent that made it. A call not yet logged reads as the
/// main agent's after a short wait, since refusing on a race would be worse.
async fn called_from_subagent(session_id: &str) -> bool {
    for attempt in 0..4 {
        if attempt > 0 {
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
        if let Some(subagent) = open_watch_call(session_id).await {
            return subagent;
        }
    }
    false
}

/// Whether the newest open call running `carbon pr watch` is a subagent's, or
/// `None` where the log's tail holds no such call.
async fn open_watch_call(session_id: &str) -> Option<bool> {
    let path = store::get_session_path(session_id).await.ok()?;
    let tail = read_tail(&path, 512 * 1024).await?;
    let mut open: Vec<(String, bool)> = Vec::new();
    for line in tail.lines() {
        let Ok(event) = serde_json::from_str::<crate::events::AgentEvent>(line) else { continue };
        match event.payload {
            AgentEventPayload::ToolCallStarted { call_id, input, tool_type: ToolType::Shell, .. } => {
                let text = input.to_string();
                if text.contains("carbon") && text.contains("pr watch") {
                    open.push((call_id, event.subagent.is_some()));
                }
            }
            AgentEventPayload::ToolCallCompleted { call_id, .. } => open.retain(|(id, _)| *id != call_id),
            _ => {}
        }
    }
    open.last().map(|(_, subagent)| *subagent)
}

async fn read_tail(path: &std::path::Path, bytes: u64) -> Option<String> {
    use tokio::io::{AsyncReadExt, AsyncSeekExt};
    let mut file = tokio::fs::File::open(path).await.ok()?;
    let len = file.metadata().await.ok()?.len();
    file.seek(std::io::SeekFrom::Start(len.saturating_sub(bytes))).await.ok()?;
    let mut buf = Vec::new();
    file.read_to_end(&mut buf).await.ok()?;
    // The first line is likely cut, and a cut line fails to parse and is skipped.
    Some(String::from_utf8_lossy(&buf).into_owned())
}

// ── the sweep ─────────────────────────────────────────────────────────────────

/// Starts the one sweep for every watch on this server.
pub(crate) fn start() {
    let every = std::env::var("CARBON_PR_WATCH_SWEEP_MS")
        .ok()
        .and_then(|ms| ms.parse().ok())
        .map(Duration::from_millis)
        .unwrap_or(SWEEP);
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(every).await;
            if let Err(error) = sweep(every).await {
                eprintln!("[pr watch err] {error:#}");
            }
        }
    });
}

fn fingerprint(mark: &github::PrMark) -> String {
    format!(
        "{} {} {:?} {} {}",
        mark.head_ref_oid.as_deref().unwrap_or(""),
        mark.updated_at.as_deref().unwrap_or(""),
        mark.checks_state,
        mark.mergeable.as_deref().unwrap_or(""),
        mark.merge_state_status.as_deref().unwrap_or(""),
    )
}

/// What one sweep decided for one watch.
enum Outcome {
    /// Nothing to tell; the bookkeeping moved.
    Quiet { seen: Seen, fingerprint: Option<String>, read: Option<(String, bool)> },
    Wake { seen: Seen, prompt: String, ending: bool, fingerprint: Option<String>, read: (String, bool) },
    /// Ends with no wake: merged, settled or gone.
    End,
    Failed(String),
}

async fn sweep(every: Duration) -> Result<()> {
    deliver_pending().await?;
    let watches = load().await?;
    if watches.is_empty() {
        return Ok(());
    }
    let now = Utc::now();
    let mut outcomes: Vec<(String, Outcome)> = Vec::new();
    let mut by_repo: HashMap<String, Vec<Watch>> = HashMap::new();
    for watch in watches {
        match store::get_session_index_item(&watch.session_id).await {
            // A wake not yet accepted is retried first; reading again would overwrite it.
            Ok(Some(item)) if !item.archived && watch.pending.is_some() => {}
            Ok(Some(item)) if !item.archived => by_repo.entry(watch.repo.clone()).or_default().push(watch),
            Ok(_) => outcomes.push((watch.id.clone(), Outcome::End)),
            Err(error) => eprintln!("[pr watch] could not read session {}: {error:#}", watch.session_id),
        }
    }
    for (_, group) in by_repo {
        // Fresh enough when it is younger than a sweep: the sidebar's poll then
        // answers for every watch on this repo.
        // Any checkout of the repo answers for all of it, so one removed worktree
        // cannot fail every watch beside it.
        let mut marks = Err("no checkout to read from".to_owned());
        let mut cwds: Vec<&str> = group.iter().map(|w| w.cwd.as_str()).collect();
        cwds.dedup();
        for cwd in cwds {
            marks = github::shared_marks(cwd, every).await;
            if marks.is_ok() {
                break;
            }
        }
        let mut details: HashMap<u64, Result<WatchedPr, String>> = HashMap::new();
        for watch in group {
            let outcome = match &marks {
                Err(why) => Outcome::Failed(why.clone()),
                Ok(marks) => {
                    let mark = marks.iter().find(|m| m.number == watch.number);
                    if mark.is_some_and(|m| m.state == github::PrMarkState::Merged) {
                        Outcome::End
                    } else {
                        let print = mark.map(fingerprint);
                        let due = due(&watch, print.as_deref(), now);
                        if !due {
                            Outcome::Quiet { seen: watch.seen.clone(), fingerprint: print, read: None }
                        } else {
                            if !details.contains_key(&watch.number) {
                                details.insert(watch.number, github::watched_pr(&watch.cwd, watch.number).await);
                            }
                            match &details[&watch.number] {
                                Err(why) => Outcome::Failed(why.clone()),
                                Ok(pr) => judge(&watch, pr, print, now),
                            }
                        }
                    }
                }
            };
            outcomes.push((watch.id.clone(), outcome));
        }
    }
    apply(outcomes, now).await?;
    deliver_pending().await
}

/// Whether this sweep reads the PR in detail.
fn due(watch: &Watch, print: Option<&str>, now: DateTime<Utc>) -> bool {
    let stale = watch.read_at.as_deref().and_then(parse).is_none_or(|at| now - at >= QUIET_REREAD);
    let checks_due = watch
        .seen
        .checks_awaited_since
        .as_deref()
        .and_then(parse)
        .is_some_and(|since| now - since >= NO_CHECKS_AFTER);
    // No open mark is a closed PR, or one past the marks' hundred: only a read says which.
    print.is_none() || watch.fingerprint.as_deref() != print || watch.in_flight || checks_due || stale
}

fn judge(watch: &Watch, pr: &WatchedPr, print: Option<String>, now: DateTime<Utc>) -> Outcome {
    let read = (stamp(now), in_flight(pr));
    match pr.state.as_str() {
        "MERGED" => Outcome::End,
        "CLOSED" => Outcome::Wake {
            seen: watch.seen.clone(),
            prompt: closed_text(watch),
            ending: true,
            fingerprint: print,
            read,
        },
        _ => {
            let report = evaluate(&watch.seen, pr, now);
            if report.changes.is_empty() {
                Outcome::Quiet { seen: report.next, fingerprint: print, read: Some(read) }
            } else {
                Outcome::Wake {
                    prompt: wake_text(watch, &report),
                    ending: report.exhausted,
                    seen: report.next,
                    fingerprint: print,
                    read,
                }
            }
        }
    }
}

/// Writes every outcome under the lock, against the list as it is now: a watch
/// stopped or replaced while GitHub was being asked stays stopped.
async fn apply(outcomes: Vec<(String, Outcome)>, now: DateTime<Utc>) -> Result<()> {
    if outcomes.is_empty() {
        return Ok(());
    }
    edit(|watches| {
        for (id, outcome) in outcomes {
            let Some(index) = watches.iter().position(|w| w.id == id) else { continue };
            let watch = &mut watches[index];
            match outcome {
                Outcome::End => {
                    watches.remove(index);
                }
                Outcome::Quiet { seen, fingerprint, read } => {
                    watch.seen = seen;
                    watch.fingerprint = fingerprint;
                    watch.failures = 0;
                    watch.failing_since = None;
                    if let Some((at, in_flight)) = read {
                        watch.read_at = Some(at);
                        watch.in_flight = in_flight;
                    }
                }
                Outcome::Wake { seen, prompt, ending, fingerprint, read } => {
                    watch.seen = seen;
                    watch.fingerprint = fingerprint;
                    watch.failures = 0;
                    watch.failing_since = None;
                    (watch.read_at, watch.in_flight) = (Some(read.0), read.1);
                    watch.wakes += 1;
                    watch.pending = Some(PendingWake { id: format!("pr-watch-{}-{}", watch.id, watch.wakes), prompt });
                    watch.ending = ending;
                }
                Outcome::Failed(why) => {
                    watch.failures += 1;
                    let since = watch.failing_since.get_or_insert_with(|| stamp(now)).clone();
                    eprintln!("[pr watch] #{} in {}: {why}", watch.number, watch.repo);
                    let long = parse(&since).is_some_and(|since| now - since >= FAILING_FOR);
                    if watch.failures >= READ_FAILURE_LIMIT && long {
                        watch.wakes += 1;
                        watch.pending = Some(PendingWake {
                            id: format!("pr-watch-{}-{}", watch.id, watch.wakes),
                            prompt: gave_up_text(watch, &why),
                        });
                        watch.ending = true;
                    }
                }
            }
        }
    })
    .await
}

/// Hands every saved wake to its session's inbox, then forgets it. The inbox
/// dedupes on the wake's identity, so a wake saved and not yet cleared when the
/// server stopped is sent again without being sent twice.
async fn deliver_pending() -> Result<()> {
    let pending: Vec<(String, String, PendingWake)> = load()
        .await?
        .into_iter()
        .filter_map(|w| w.pending.clone().map(|p| (w.id, w.session_id, p)))
        .collect();
    for (id, session_id, wake) in pending {
        let receipt = carbon_proto::OperationReceipt {
            request_id: wake.id.clone(),
            operation_id: wake.id.clone(),
            session_id: session_id.clone(),
            worktree_name: None,
        };
        let delivered = manager().accept_inbox(&receipt, &wake.prompt, None).await;
        let gone = match &delivered {
            Ok(_) => false,
            Err(error) => {
                let why = format!("{error:#}");
                eprintln!("[pr watch] wake for {session_id} not accepted: {why}");
                why.contains(crate::orchestration::inbox::RECIPIENT_DELETED) || why.contains("no longer exists")
            }
        };
        if delivered.is_ok() || gone {
            let stopped = edit(|watches| match watches.iter().position(|w| w.id == id) {
                Some(index) => {
                    if gone || watches[index].ending {
                        watches.remove(index);
                    } else {
                        watches[index].pending = None;
                    }
                    false
                }
                None => true,
            })
            .await?;
            // Unwatched while the inbox was being asked: take the wake back.
            if stopped && delivered.is_ok() {
                let reference = carbon_proto::DeliveryRef { session_id: session_id.clone(), message_id: wake.id.clone() };
                let _ = crate::orchestration::inbox::status(reference, true).await;
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(minute: i64) -> DateTime<Utc> {
        DateTime::parse_from_rfc3339("2026-12-12T10:00:00Z").unwrap().with_timezone(&Utc) + chrono::Duration::minutes(minute)
    }

    fn check(name: &str, state: CheckState, required: bool) -> WatchedCheck {
        WatchedCheck { name: name.into(), state, url: Some(format!("https://ci/{name}")), required }
    }

    fn remark(id: &str, author: &str, minute: i64) -> Remark {
        Remark {
            id: id.into(),
            author: author.into(),
            body: format!("comment {id}"),
            at: stamp(at(minute)),
            url: format!("https://gh/{id}"),
            path: None,
            review_state: None,
        }
    }

    fn pr(head: &str, checks: Vec<WatchedCheck>, remarks: Vec<Remark>, mergeable: &str) -> WatchedPr {
        WatchedPr {
            url: "https://github.com/o/r/pull/12".into(),
            state: "OPEN".into(),
            base_branch: "main".into(),
            head_sha: head.into(),
            mergeable: mergeable.into(),
            viewer: "me".into(),
            checks,
            remarks,
        }
    }

    fn kinds(report: &Report) -> Vec<&'static str> {
        report
            .changes
            .iter()
            .map(|c| match c {
                Change::ChecksFailed(_) => "failed",
                Change::ChecksPassed { .. } => "passed",
                Change::Remarks(_) => "remarks",
                Change::NoChecks { .. } => "no-checks",
                Change::Conflicting => "conflicting",
            })
            .collect()
    }

    #[test]
    fn a_new_watch_counts_what_is_already_there_as_told() {
        let start = pr("a", vec![check("build", CheckState::Failure, false)], vec![remark("c1", "bob", 0)], "CONFLICTING");
        let seen = seed(&start, at(1));
        assert_eq!(seen.failed_checks, ["build"]);
        assert!(seen.conflicting);
        assert!(evaluate(&seen, &start, at(2)).changes.is_empty());
    }

    #[test]
    fn a_failed_check_wakes_once_and_a_push_resets_it() {
        let running = pr("a", vec![check("build", CheckState::Pending, false)], vec![], "MERGEABLE");
        let seen = seed(&running, at(0));
        let failing = pr("a", vec![check("build", CheckState::Failure, false)], vec![], "MERGEABLE");
        let first = evaluate(&seen, &failing, at(2));
        assert_eq!(kinds(&first), ["failed"]);
        assert!(evaluate(&first.next, &failing, at(4)).changes.is_empty());
        let pushed = pr("b", vec![check("build", CheckState::Failure, false)], vec![], "MERGEABLE");
        assert_eq!(kinds(&evaluate(&first.next, &pushed, at(6))), ["failed"]);
    }

    #[test]
    fn required_checks_passing_wakes_while_advisory_ones_still_run() {
        let running = pr(
            "a",
            vec![check("build", CheckState::Pending, true), check("lint", CheckState::Pending, false)],
            vec![],
            "MERGEABLE",
        );
        let seen = seed(&running, at(0));
        let required_done = pr(
            "a",
            vec![check("build", CheckState::Success, true), check("lint", CheckState::Pending, false)],
            vec![],
            "MERGEABLE",
        );
        let report = evaluate(&seen, &required_done, at(2));
        assert_eq!(report.changes, [Change::ChecksPassed { count: 1, required: true }]);
        assert!(evaluate(&report.next, &required_done, at(4)).changes.is_empty());
        // A second required check registering later is news again.
        let grew = pr(
            "a",
            vec![check("build", CheckState::Success, true), check("e2e", CheckState::Success, true)],
            vec![],
            "MERGEABLE",
        );
        assert_eq!(evaluate(&report.next, &grew, at(6)).changes, [Change::ChecksPassed { count: 2, required: true }]);
    }

    #[test]
    fn with_no_required_checks_every_check_must_pass() {
        let seen = seed(&pr("a", vec![check("a", CheckState::Pending, false)], vec![], "MERGEABLE"), at(0));
        let half = pr("a", vec![check("a", CheckState::Success, false), check("b", CheckState::Pending, false)], vec![], "MERGEABLE");
        assert!(evaluate(&seen, &half, at(1)).changes.is_empty());
        let all = pr("a", vec![check("a", CheckState::Success, false), check("b", CheckState::Skipped, false)], vec![], "MERGEABLE");
        assert_eq!(evaluate(&seen, &all, at(2)).changes, [Change::ChecksPassed { count: 2, required: false }]);
    }

    #[test]
    fn remarks_from_others_wake_and_the_viewers_own_never_do() {
        let seen = seed(&pr("a", vec![], vec![remark("old", "bob", 0)], "MERGEABLE"), at(0));
        let now = pr("a", vec![], vec![remark("old", "bob", 0), remark("mine", "me", 1), remark("new", "bob", 1)], "MERGEABLE");
        let report = evaluate(&seen, &now, at(2));
        let Change::Remarks(fresh) = &report.changes[0] else { panic!("{:?}", report.changes) };
        assert_eq!(fresh.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(), ["new"]);
        // A second remark stamped the same second as the last one told still wakes.
        let tie = pr("a", vec![], vec![remark("new", "bob", 1), remark("tie", "bob", 1)], "MERGEABLE");
        let again = evaluate(&report.next, &tie, at(3));
        assert!(matches!(&again.changes[..], [Change::Remarks(r)] if r.len() == 1 && r[0].id == "tie"));
        assert!(evaluate(&again.next, &tie, at(4)).changes.is_empty());
    }

    #[test]
    fn a_review_published_a_second_behind_the_watermark_still_wakes() {
        let seen = seed(&pr("a", vec![], vec![], "MERGEABLE"), at(0));
        assert_eq!(seen.remarks_through, "", "no remark yet, so no clock of ours to trust");
        let mut bot = remark("bot", "bot", 5);
        bot.at = "2026-12-12T10:05:10Z".into();
        let first = evaluate(&seen, &pr("a", vec![], vec![bot.clone()], "MERGEABLE"), at(6));
        assert_eq!(first.next.remarks_through, "2026-12-12T10:05:10Z");
        // Published at 10:05:09 by GitHub's stamp, read only on the next sweep.
        let mut review = remark("review", "alice", 5);
        review.at = "2026-12-12T10:05:09Z".into();
        let late = evaluate(&first.next, &pr("a", vec![], vec![bot, review], "MERGEABLE"), at(8));
        assert!(matches!(&late.changes[..], [Change::Remarks(r)] if r.len() == 1 && r[0].id == "review"));
        assert_eq!(late.next.remarks_through, "2026-12-12T10:05:10Z");
    }

    #[test]
    fn a_cancelled_duplicate_beside_a_passing_run_is_not_a_failure() {
        let seen = seed(&pr("a", vec![check("build", CheckState::Pending, false)], vec![], "MERGEABLE"), at(0));
        let both = pr(
            "a",
            vec![check("build", CheckState::Cancelled, false), check("build", CheckState::Success, false)],
            vec![],
            "MERGEABLE",
        );
        assert_eq!(evaluate(&seen, &both, at(2)).changes, [Change::ChecksPassed { count: 1, required: false }]);
        let alone = pr("a", vec![check("build", CheckState::Cancelled, false)], vec![], "MERGEABLE");
        assert_eq!(kinds(&evaluate(&seen, &alone, at(2))), ["failed"]);
    }

    #[test]
    fn a_conflict_wakes_once_and_unknown_keeps_it() {
        let seen = seed(&pr("a", vec![], vec![], "MERGEABLE"), at(0));
        let conflict = evaluate(&seen, &pr("a", vec![], vec![], "CONFLICTING"), at(1));
        assert_eq!(kinds(&conflict), ["conflicting"]);
        assert!(evaluate(&conflict.next, &pr("a", vec![], vec![], "UNKNOWN"), at(2)).next.conflicting);
        // A push that leaves it conflicting says so again.
        assert_eq!(kinds(&evaluate(&conflict.next, &pr("b", vec![], vec![], "CONFLICTING"), at(3))), ["conflicting"]);
    }

    #[test]
    fn no_checks_after_a_push_wakes_once_after_fifteen_minutes() {
        let seen = seed(&pr("a", vec![], vec![], "MERGEABLE"), at(0));
        let quiet = pr("a", vec![], vec![], "MERGEABLE");
        assert!(evaluate(&seen, &quiet, at(14)).changes.is_empty());
        let told = evaluate(&seen, &quiet, at(15));
        assert_eq!(told.changes, [Change::NoChecks { minutes: 15 }]);
        assert!(evaluate(&told.next, &quiet, at(40)).changes.is_empty());
    }

    #[test]
    fn comment_only_wakes_stop_the_watch_and_other_news_resets_the_count() {
        let mut seen = seed(&pr("a", vec![], vec![], "MERGEABLE"), at(0));
        let mut remarks = Vec::new();
        for n in 1..COMMENT_WAKE_LIMIT as i64 {
            remarks.push(remark(&format!("c{n}"), "bot", n));
            let report = evaluate(&seen, &pr("a", vec![check("x", CheckState::Pending, false)], remarks.clone(), "MERGEABLE"), at(n));
            assert!(!report.exhausted);
            seen = report.next;
        }
        assert_eq!(seen.comment_wakes, COMMENT_WAKE_LIMIT - 1);
        // A failed check alongside a comment is progress.
        remarks.push(remark("c-reset", "bot", 30));
        let reset = evaluate(&seen, &pr("a", vec![check("x", CheckState::Failure, false)], remarks.clone(), "MERGEABLE"), at(30));
        assert_eq!(reset.next.comment_wakes, 0);
        remarks.push(remark("c-last", "bot", 31));
        let mut last = seen.clone();
        last.remarks_through = reset.next.remarks_through.clone();
        last.remark_ids = reset.next.remark_ids.clone();
        let stop = evaluate(&last, &pr("a", vec![check("x", CheckState::Pending, false)], remarks, "MERGEABLE"), at(31));
        assert!(stop.exhausted);
        assert!(wake_text(&watch_for(), &stop).contains("stopped watching after 5"));
    }

    fn watch_for() -> Watch {
        Watch {
            id: "w".into(),
            session_id: "s".into(),
            cwd: "/x".into(),
            repo: "o/r".into(),
            number: 12,
            url: "https://github.com/o/r/pull/12".into(),
            base_branch: "main".into(),
            started_at: stamp(at(0)),
            seen: Seen::default(),
            wakes: 0,
            pending: None,
            ending: false,
            fingerprint: None,
            read_at: None,
            in_flight: false,
            failures: 0,
            failing_since: None,
        }
    }

    #[test]
    fn a_wake_lists_each_change_for_the_agent() {
        let seen = seed(&pr("abcdef0", vec![check("build", CheckState::Pending, false)], vec![], "MERGEABLE"), at(0));
        let mut r = remark("c1", "alice", 1);
        r.path = Some("src/x.rs".into());
        r.body = "<!-- bot -->Please   rename\nthis".into();
        let now = pr("abcdef0", vec![check("build", CheckState::Failure, false)], vec![r], "CONFLICTING");
        let text = wake_text(&watch_for(), &evaluate(&seen, &now, at(2)));
        assert!(text.starts_with("[Carbon is watching pull request #12 for you: https://github.com/o/r/pull/12]"));
        assert!(text.contains("- Checks failed on abcdef0:\n  - build https://ci/build"));
        assert!(text.contains("  - alice on src/x.rs: \"Please rename this\" https://gh/c1"));
        assert!(text.contains("- The branch now conflicts with main."));
        assert!(text.contains("including after you hand back"));
    }

    #[test]
    fn a_long_body_is_cut_on_a_character_not_a_byte() {
        let body = "é".repeat(400);
        let cut = snippet(&body);
        assert_eq!(cut.chars().count(), SNIPPET);
        assert!(cut.ends_with("..."));
    }

    #[test]
    fn a_quiet_watch_reads_only_when_its_mark_moves_or_it_is_due() {
        let mut watch = watch_for();
        watch.fingerprint = Some("x".into());
        watch.read_at = Some(stamp(at(0)));
        assert!(!due(&watch, Some("x"), at(2)));
        assert!(due(&watch, Some("y"), at(2)));
        assert!(due(&watch, None, at(2)));
        assert!(due(&watch, Some("x"), at(10)));
        watch.in_flight = true;
        assert!(due(&watch, Some("x"), at(2)));
    }
}
