//! The server owns the clock. A cursor and its reserved session ID reach disk in one rename.
use crate::{
    board::{
        backend::{Claimed, Event, Message},
        trigger::{Mode, Trigger as BoardTrigger},
    },
    events::{AgentEvent, AgentEventPayload, ApprovalPolicy, TurnStatus},
    harness::Harness,
    models::{Effort, ModelId},
    orchestration, session,
    sink::Sink,
    store, Fail,
};
use anyhow::{anyhow, bail, ensure, Context, Result};
use chrono::{DateTime, Datelike, NaiveDate, NaiveTime, TimeZone, Timelike, Utc};
use chrono_tz::Tz;
use serde::{Deserialize, Serialize};
use std::{
    path::{Path, PathBuf},
    sync::OnceLock,
    time::Duration,
};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::sync::{mpsc, Mutex};
use uuid::Uuid;

mod draft;
pub(crate) use draft::draft;

type Instant = DateTime<Utc>;

/// Every run opens a session, so a tighter interval mostly fills the sidebar.
const MIN_INTERVAL: u32 = 5;
const MAX_INTERVAL: u32 = 12 * 60;
/// A 5-minute interval claims 288 runs a day, and every claim rewrites this
/// file whole and the page draws every run.
const KEPT_RUNS: usize = 100;
/// Board messages waiting while a run is busy. Small on purpose: a burst past it
/// is a channel this automation cannot keep up with, which the page says.
pub(crate) const QUEUE_CAP: usize = 5;
/// Board message IDs remembered per automation, so a replay after a restart starts nothing twice.
const HANDLED_CAP: usize = 500;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "snake_case")]
enum Frequency {
    Once,
    Daily,
    Weekdays,
    Weekly,
    Interval,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
pub(crate) struct Schedule {
    frequency: Frequency,
    timezone: String,
    time: NaiveTime,
    date: Option<NaiveDate>,
    weekday: Option<u32>,
    /// Minutes between runs for `Interval`. Slots restart from `time` each local
    /// day, so a step that does not divide a day never drifts across days.
    #[serde(default)]
    every: Option<u32>,
}

impl Schedule {
    pub(crate) fn next(&self, after: Instant) -> Result<Option<Instant>> {
        let tz: Tz = self
            .timezone
            .parse()
            .map_err(|_| anyhow!("Choose an IANA timezone."))?;
        let at_time = |date: NaiveDate, time: NaiveTime| {
            tz.from_local_datetime(&date.and_time(time))
                .earliest()
                .map(|t| t.to_utc())
        };
        let at = |date: NaiveDate| at_time(date, self.time);
        if self.frequency == Frequency::Interval {
            let every = self
                .every
                .filter(|m| (MIN_INTERVAL..=MAX_INTERVAL).contains(m))
                .context("Choose an interval from 5 minutes to 12 hours.")?;
            let step = every * 60;
            let first = self.time.num_seconds_from_midnight() % step;
            let mut date = after.with_timezone(&tz).date_naive();
            for _ in 0..3 {
                for second in (first..86_400).step_by(step as usize) {
                    let time = NaiveTime::from_num_seconds_from_midnight_opt(second, 0)
                        .context("Time is out of range.")?;
                    if let Some(time) = at_time(date, time).filter(|time| *time > after) {
                        return Ok(Some(time));
                    }
                }
                date = date.succ_opt().context("Date is out of range.")?;
            }
            bail!("Could not find the next occurrence.");
        }
        if self.frequency == Frequency::Once {
            let time = at(self.date.context("Choose a date.")?)
                .context("This time does not exist in this timezone on that date.")?;
            return Ok((time > after).then_some(time));
        }
        if self.frequency == Frequency::Weekly {
            ensure!(self.weekday.is_some_and(|d| d < 7), "Choose a weekday.");
        }
        let mut date = after.with_timezone(&tz).date_naive();
        // Two weeks include the next weekly occurrence even if this week's time is in a DST gap.
        for _ in 0..15 {
            let day = date.weekday().num_days_from_monday();
            let matches = match self.frequency {
                Frequency::Daily => true,
                Frequency::Weekdays => day < 5,
                Frequency::Weekly => Some(day) == self.weekday,
                Frequency::Once | Frequency::Interval => unreachable!(),
            };
            if matches {
                if let Some(time) = at(date).filter(|time| *time > after) {
                    return Ok(Some(time));
                }
            }
            date = date.succ_opt().context("Date is out of range.")?;
        }
        bail!("Could not find the next occurrence.")
    }

    /// The editor and the scheduler resolve local wall time with the same rules.
    pub(crate) fn preview(&self, after: Instant) -> Result<Instant> {
        self.next(after)?.context("Choose a time in the future.")
    }
}

#[derive(Clone, Serialize, Deserialize)]
pub(crate) struct Spec {
    name: String,
    prompt: String,
    #[serde(deserialize_with = "crate::paths::plain")]
    project: String,
    harness: Harness,
    model: ModelId,
    schedule: Schedule,
    /// Saved before stances existed, an automation keeps asking for every action.
    #[serde(default = "manual")]
    stance: ApprovalPolicy,
    /// `None` runs at the agent's default, as every automation did before this field.
    #[serde(default, deserialize_with = "effort_or_none", skip_serializing_if = "Option::is_none")]
    effort: Option<Effort>,
    /// Runs on Board messages instead of the clock. `schedule` stays on disk,
    /// parked on a date long past, so a build that predates this field reads
    /// the file and never fires it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    board: Option<BoardTrigger>,
}

fn manual() -> ApprovalPolicy {
    ApprovalPolicy::Manual
}

/// A level only a newer build can spell drops to the agent default, since the
/// whole file is one parse and a failed one reads as no automations at all.
fn effort_or_none<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<Effort>, D::Error> {
    let value = Option::<String>::deserialize(d)?;
    Ok(value.as_deref().and_then(Effort::from_arg))
}

/// A Board message held while a run is busy.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Queued {
    message: Message,
    link: String,
    at: Instant,
}

/// Where a Board trigger stands. The cursor and the handled IDs are written in
/// the same rename as the run or queue entry a message produced, so a restart
/// resumes after it and never runs it twice.
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BoardState {
    #[serde(default)]
    cursor: Option<String>,
    #[serde(default)]
    handled: std::collections::VecDeque<String>,
    #[serde(default)]
    queue: Vec<Queued>,
    #[serde(default)]
    overflow: u32,
    #[serde(default)]
    overflow_at: Option<Instant>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Automation {
    id: String,
    spec: Spec,
    enabled: bool,
    next_run: Option<Instant>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    board: Option<BoardState>,
    /// The Board channel whose archiving paused it. Cleared by resuming or editing it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    paused_for: Option<ChannelPause>,
    /// The listener's word on this automation, filled in for the page alone.
    #[serde(default, skip_deserializing, skip_serializing_if = "Option::is_none")]
    live: Option<serde_json::Value>,
}

/// Why an automation or routine stopped: its trigger's Board channel was archived.
/// Kept after a restore, so the page can offer Resume instead of resuming by itself.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ChannelPause {
    pub channel: String,
    pub at: Instant,
}

#[derive(Clone, Copy, PartialEq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Status {
    Running,
    NeedsApproval,
    Succeeded,
    Failed,
    Skipped,
    Interrupted,
}

/// The Board message or task a run came from, and what Carbon did with it after.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RunBoard {
    pub channel: String,
    pub message_id: String,
    pub thread: String,
    pub author: String,
    pub link: String,
    /// A claimed task, settled when the run ends.
    #[serde(default)]
    pub task: bool,
    /// Whether the reply, completion or release is done, so a restart finishes the rest.
    #[serde(default)]
    pub settled: bool,
    #[serde(default)]
    pub reply_id: Option<String>,
    /// What happened on Board after the run, in words.
    #[serde(default)]
    pub note: Option<String>,
    /// The claim this run works under, kept so settlement after a restart writes
    /// with this claim and no later one. Never sent to the app.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lease: Option<crate::board::backend::Lease>,
    /// The run was stopped and its task held, until the user retries it.
    #[serde(default)]
    pub held: bool,
    /// The board ended this run's claim while it ran.
    #[serde(default)]
    pub lease_lost: bool,
}

impl Run {
    /// Ended because someone asked: a turn that finished anyway is a success.
    fn stopped(&self) -> bool {
        self.stop_requested && self.status != Status::Succeeded
    }

    /// Never pruned: a running one's completion still has to find it, an unsettled
    /// one still owes Board an answer, and a held one carries the only Retry.
    fn kept(&self) -> bool {
        self.status == Status::Running || self.board.as_ref().is_some_and(|b| !b.settled || b.held)
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Run {
    id: String,
    automation_id: String,
    at: Instant,
    scheduled_for: Option<Instant>,
    session_id: Option<String>,
    status: Status,
    detail: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    board: Option<RunBoard>,
    /// Someone asked this run to stop: Stop in the app or `carbon session stop`. Written
    /// before the interrupt is sent, so neither a crashed agent nor a lost server, which
    /// also end a turn as interrupted, is ever taken for one.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    stop_requested: bool,
}

#[derive(Clone, Default, Serialize, Deserialize)]
pub(crate) struct State {
    automations: Vec<Automation>,
    runs: Vec<Run>,
}

type Job = (Spec, String);

/// What one Board event did to an automation.
#[derive(Debug, PartialEq)]
pub(crate) enum Delivery {
    /// Not a new message this trigger takes, or one already handled.
    Ignored,
    Queued,
    /// The queue was full; the message is recorded as a skipped run.
    Overflow,
    Launch,
}

/// A schedule that never comes round, kept on a Board automation for builds
/// that read `schedule` as required.
fn dormant(timezone: String) -> Schedule {
    Schedule {
        frequency: Frequency::Once,
        timezone,
        time: NaiveTime::MIN,
        date: NaiveDate::from_ymd_opt(2000, 1, 1),
        weekday: None,
        every: None,
    }
}

enum Trigger {
    Manual,
    ResumeExpired,
    Timer { available_since: Instant },
}

impl State {
    fn automation(&mut self, id: &str) -> Result<&mut Automation> {
        self.automations
            .iter_mut()
            .find(|a| a.id == id)
            .context("Automation no longer exists.")
    }

    fn save(&mut self, id: Option<String>, mut spec: Spec, now: Instant) -> Result<String> {
        ensure!(
            !spec.name.trim().is_empty() && !spec.prompt.trim().is_empty(),
            "Enter a name and a prompt."
        );
        ensure!(
            spec.harness.controls().modes.contains(&spec.stance),
            "This agent can't run under that stance."
        );
        if let Some(trigger) = spec.board.take() {
            spec.board = Some(trigger.normalized()?);
            spec.schedule = dormant(spec.schedule.timezone.clone());
        }
        if let Some(id) = id {
            let a = self.automation(&id)?;
            if spec.board.is_some() {
                a.next_run = None;
                // A new channel or filter starts at the channel's head, not in another's backlog.
                if a.spec.board != spec.board {
                    a.board = Some(BoardState::default());
                }
            } else {
                a.board = None;
                if a.spec.schedule != spec.schedule || a.spec.board.is_some() {
                    a.next_run = Some(spec.schedule.preview(now)?);
                }
            }
            a.spec = spec;
            return Ok(id);
        }
        let id = Uuid::now_v7().to_string();
        let (next_run, board) = match spec.board {
            Some(_) => (None, Some(BoardState::default())),
            None => (Some(spec.schedule.preview(now)?), None),
        };
        self.automations.push(Automation {
            id: id.clone(),
            spec,
            enabled: true,
            next_run,
            board,
            paused_for: None,
            live: None,
        });
        Ok(id)
    }

    fn enable(&mut self, id: &str, enabled: bool, now: Instant) -> Result<()> {
        let a = self.automation(id)?;
        let resuming = enabled && !a.enabled;
        a.enabled = enabled;
        if enabled {
            a.paused_for = None;
        }
        if resuming && a.spec.board.is_some() {
            // A pause means what was posted meanwhile is not this automation's.
            a.board.get_or_insert_default().cursor = None;
            return Ok(());
        }
        if resuming {
            if a.spec.schedule.frequency == Frequency::Once {
                if a.next_run.is_some_and(|due| due <= now) {
                    self.claim(id, now, Trigger::ResumeExpired)?;
                }
            } else {
                a.next_run = a.spec.schedule.next(now)?;
            }
        }
        Ok(())
    }

    fn claim(&mut self, id: &str, now: Instant, trigger: Trigger) -> Result<Option<Job>> {
        let busy = self
            .runs
            .iter()
            .any(|r| r.automation_id == id && r.status == Status::Running);
        let a = self
            .automations
            .iter_mut()
            .find(|a| a.id == id)
            .context("Automation no longer exists.")?;
        let mut reason = None;
        let mut occurrence = None;
        if !matches!(trigger, Trigger::Manual) {
            let Some(due) = a.next_run.filter(|d| a.enabled && *d <= now) else {
                return Ok(None);
            };
            occurrence = Some(due);
            a.next_run = a.spec.schedule.next(now)?;
            // A clock correction followed by resume or edit can point the cursor back at a consumed instant.
            if self
                .runs
                .iter()
                .any(|r| r.automation_id == id && r.scheduled_for == Some(due))
            {
                return Ok(None);
            }
            reason = match trigger {
                Trigger::ResumeExpired => Some("The schedule was paused at this time."),
                Trigger::Timer { available_since }
                    if due < available_since && a.spec.schedule.frequency != Frequency::Once =>
                {
                    Some("Missed while the scheduler was unavailable.")
                }
                _ if busy => Some("The previous run was still active."),
                _ => None,
            };
        } else {
            ensure!(!busy, "This automation already has an active run.");
            ensure!(a.spec.board.is_none(), "This automation runs on Board messages.");
        }
        let job = reason
            .is_none()
            .then(|| (a.spec.clone(), Uuid::now_v7().to_string()));
        self.runs.push(Run {
            id: Uuid::now_v7().to_string(),
            automation_id: id.into(),
            at: now,
            scheduled_for: occurrence,
            session_id: job.as_ref().map(|(_, session)| session.clone()),
            status: if reason.is_some() {
                Status::Skipped
            } else {
                Status::Running
            },
            detail: reason.map(str::to_owned),
            board: None,
            stop_requested: false,
        });
        self.prune(id);
        Ok(job)
    }

    fn busy(&self, id: &str) -> bool {
        self.runs.iter().any(|r| r.automation_id == id && r.status == Status::Running)
    }

    /// A run for one Board message or task: its prompt framed as untrusted
    /// content, and the message recorded on the run.
    fn launch_board(&mut self, id: &str, message: &Message, link: &str, lease: Option<&crate::board::backend::Lease>, now: Instant) -> Result<Job> {
        let task = lease.is_some();
        let a = self.automation(id)?;
        let mut spec = a.spec.clone();
        spec.prompt = crate::board::trigger::frame(&spec.prompt, message, link, task);
        let session = Uuid::now_v7().to_string();
        self.runs.push(Run {
            id: Uuid::now_v7().to_string(),
            automation_id: id.into(),
            at: now,
            scheduled_for: None,
            session_id: Some(session.clone()),
            status: Status::Running,
            detail: None,
            board: Some(RunBoard {
                channel: message.channel.clone(),
                message_id: message.id.clone(),
                thread: message.root().to_owned(),
                author: message.author_label(),
                link: link.to_owned(),
                task,
                settled: false,
                reply_id: None,
                note: None,
                lease: lease.cloned(),
                held: false,
                lease_lost: false,
            }),
            stop_requested: false,
        });
        self.prune(id);
        Ok((spec, session))
    }

    /// One followed event: the cursor moves past it in the same write as
    /// whatever it starts, so a restart resumes after it.
    fn deliver(&mut self, id: &str, event: &Event, me: &str, link: &str, now: Instant) -> Result<(Delivery, Option<Job>)> {
        let busy = self.busy(id);
        let a = self.automation(id)?;
        let trigger = a.spec.board.clone().context("This automation no longer runs on Board messages.")?;
        let enabled = a.enabled;
        let state = a.board.get_or_insert_default();
        state.cursor = Some(event.cursor.clone());
        let Some(message) = event.message.as_ref().filter(|_| event.kind == "message.posted") else {
            return Ok((Delivery::Ignored, None));
        };
        if !enabled || trigger.mode != Mode::Events || !trigger.matches(message, me) || state.handled.contains(&message.id) {
            return Ok((Delivery::Ignored, None));
        }
        state.handled.push_back(message.id.clone());
        while state.handled.len() > HANDLED_CAP {
            state.handled.pop_front();
        }
        if !busy {
            return Ok((Delivery::Launch, Some(self.launch_board(id, message, link, None, now)?)));
        }
        if state.queue.len() < QUEUE_CAP {
            state.queue.push(Queued { message: message.clone(), link: link.to_owned(), at: now });
            return Ok((Delivery::Queued, None));
        }
        state.overflow += 1;
        state.overflow_at = Some(now);
        self.runs.push(Run {
            id: Uuid::now_v7().to_string(),
            automation_id: id.into(),
            at: now,
            scheduled_for: None,
            session_id: None,
            status: Status::Skipped,
            detail: Some(format!("The queue was full ({QUEUE_CAP} messages waiting).")),
            board: Some(RunBoard {
                channel: message.channel.clone(),
                message_id: message.id.clone(),
                thread: message.root().to_owned(),
                author: message.author_label(),
                link: link.to_owned(),
                task: false,
                settled: true,
                reply_id: None,
                note: None,
                lease: None,
                held: false,
                lease_lost: false,
            }),
            stop_requested: false,
        });
        self.prune(id);
        Ok((Delivery::Overflow, None))
    }

    /// The oldest queued message, once the automation is free again.
    fn next_queued(&mut self, id: &str, now: Instant) -> Result<Option<Job>> {
        if self.busy(id) {
            return Ok(None);
        }
        let a = self.automation(id)?;
        if !a.enabled || a.spec.board.is_none() {
            return Ok(None);
        }
        let Some(state) = a.board.as_mut().filter(|s| !s.queue.is_empty()) else {
            return Ok(None);
        };
        let next = state.queue.remove(0);
        self.launch_board(id, &next.message, &next.link, None, now).map(Some)
    }

    /// A task the worker claimed. `None` where it should not have: the automation
    /// stopped being a worker, or got busy, so the caller releases the task.
    fn claim_task(&mut self, id: &str, claimed: &Claimed, link: &str, now: Instant) -> Result<Option<Job>> {
        if self.busy(id) {
            return Ok(None);
        }
        let a = self.automation(id)?;
        if !a.enabled || a.spec.board.as_ref().is_none_or(|t| t.mode != Mode::Worker) {
            return Ok(None);
        }
        self.launch_board(id, &claimed.task, link, Some(&claimed.lease), now).map(Some)
    }

    /// Drops this automation's oldest finished runs past `KEPT_RUNS`, never one
    /// `Run::kept` keeps.
    fn prune(&mut self, id: &str) {
        let finished = self
            .runs
            .iter()
            .filter(|r| r.automation_id == id && !r.kept())
            .count();
        let mut excess = finished.saturating_sub(KEPT_RUNS);
        self.runs.retain(|r| {
            if excess == 0 || r.automation_id != id || r.kept() {
                return true;
            }
            excess -= 1;
            false
        });
    }

    /// Closes the run in `session`, answering its automation and whether Board waits on it.
    fn finish(&mut self, session: &str, status: Status, detail: Option<String>) -> (Option<String>, bool) {
        let Some(run) = self.active(session) else { return (None, false) };
        // A run that lost its claim worked on what became someone else's task.
        if run.board.as_ref().is_some_and(|b| b.lease_lost) {
            run.status = Status::Failed;
            run.detail = Some("The board ended this run's claim on its task, so Carbon stopped it.".into());
        } else {
            run.status = status;
            run.detail = detail;
        }
        (Some(run.automation_id.clone()), run.board.is_some())
    }

    /// Records that the board ended the claim of the run in `session`, whether or not its
    /// turn has ended since: a finished run not yet settled must not publish either.
    fn lose_lease(&mut self, session: &str) {
        let run = self.runs.iter_mut().rev().find(|r| r.session_id.as_deref() == Some(session));
        let Some(run) = run.filter(|r| r.board.as_ref().is_some_and(|b| !b.settled)) else { return };
        run.board.as_mut().unwrap().lease_lost = true;
        if run.status == Status::Succeeded {
            run.status = Status::Failed;
            run.detail = Some("The board ended this run's claim on its task, so Carbon stopped it.".into());
        }
    }

    /// Finished Board runs that still owe Board an answer.
    fn unsettled(&self) -> Vec<Unsettled> {
        self.runs
            .iter()
            .filter(|r| !matches!(r.status, Status::Running | Status::NeedsApproval))
            .filter_map(|r| {
                let board = r.board.clone().filter(|b| !b.settled)?;
                let lease_lost = board.lease_lost;
                let automation = self.automations.iter().find(|a| a.id == r.automation_id);
                Some(Unsettled {
                    run_id: r.id.clone(),
                    trigger: automation.and_then(|a| a.spec.board.clone()),
                    board,
                    succeeded: r.status == Status::Succeeded && !lease_lost,
                    stopped: r.stopped(),
                    lease_lost,
                    detail: r.detail.clone(),
                    session_id: r.session_id.clone(),
                    title: automation.map(|a| a.spec.name.clone()).unwrap_or_default(),
                })
            })
            .collect()
    }

    /// Marks the run in `session` as stopped on purpose, before the interrupt goes out.
    fn request_stop(&mut self, session: &str) -> bool {
        match self.active(session) {
            Some(run) => {
                run.stop_requested = true;
                true
            }
            None => false,
        }
    }

    fn active(&mut self, session: &str) -> Option<&mut Run> {
        self.runs
            .iter_mut()
            .rev()
            .find(|r| r.status == Status::Running && r.session_id.as_deref() == Some(session))
    }
}

struct Service {
    path: PathBuf,
    state: Mutex<State>,
    completions: mpsc::UnboundedSender<(String, Status, Option<String>)>,
    sink: Sink,
}
static SERVICE: OnceLock<Service> = OnceLock::new();

fn service() -> Result<&'static Service> {
    SERVICE
        .get()
        .context("Automations could not start. Check the Carbon server log.")
}

impl Service {
    /// Failure leaves both the in-memory cursor and the caller's right to dispatch unchanged.
    async fn update<T>(&self, edit: impl FnOnce(&mut State) -> Result<T>) -> Result<T> {
        let mut state = self.state.lock().await;
        let mut changed = state.clone();
        let result = edit(&mut changed)?;
        persist(&self.path, &changed)?;
        *state = changed;
        Ok(result)
    }

    async fn finish(&self, session: &str, status: Status, detail: Option<String>) -> Result<()> {
        if self.state.lock().await.active(session).is_none() {
            return Ok(());
        }
        let detail = if status == Status::Succeeded && detail.is_none() {
            first_turn(session).await.ok().and_then(|(_, text)| text)
        } else {
            detail
        };
        let (automation, board) = self.update(|s| Ok(s.finish(session, status, detail))).await?;
        if board {
            crate::board::settle_soon();
        }
        if let Some(id) = automation {
            self.launch_queued(&id).await;
        }
        Ok(())
    }

    /// Starts the next queued Board message, if the automation is free.
    async fn launch_queued(&self, id: &str) {
        match self.update(|s| s.next_queued(id, Utc::now())).await {
            Ok(Some(job)) => launch(job, self.sink.clone()),
            Ok(None) => {}
            Err(e) => eprintln!("[automation queue] {e:#}"),
        }
    }
}

fn persist(path: &Path, state: &State) -> Result<()> {
    store::write_private_atomic(path, &serde_json::to_vec(state)?)?;
    #[cfg(unix)]
    std::fs::File::open(path.parent().context("Missing automations directory")?)?.sync_all()?;
    Ok(())
}

fn outcome(event: &AgentEvent) -> Option<(Status, Option<String>)> {
    if event.subagent.is_some() {
        return None;
    }
    let AgentEventPayload::TurnCompleted {
        status,
        stop_reason,
        final_text,
        ..
    } = &event.payload
    else {
        return None;
    };
    let status = if stop_reason
        .as_deref()
        .is_some_and(orchestration::tasks::interrupted)
    {
        Status::Interrupted
    } else if *status == TurnStatus::Success {
        Status::Succeeded
    } else {
        Status::Failed
    };
    let detail = final_text
        .as_deref()
        .filter(|t| !t.trim().is_empty())
        .or(match status {
            Status::Failed => Some("Turn failed"),
            Status::Interrupted => Some("Turn interrupted"),
            _ => None,
        })
        .map(|text| text.chars().take(500).collect());
    Some((status, detail))
}

/// Capture terminal events even with every window closed.
pub(crate) fn observe(event: &str, payload: &serde_json::Value) {
    if event != "agent_event" || payload["payload"]["type"] != "turn_completed" {
        return;
    }
    let Some(service) = SERVICE.get() else { return };
    if let Ok(event) = serde_json::from_value::<AgentEvent>(payload.clone()) {
        if let Some((status, detail)) = outcome(&event) {
            let _ = service.completions.send((event.session_id, status, detail));
        }
    }
}

/// A later conversation in this session must never replace the scheduled prompt's result.
async fn first_turn(session: &str) -> Result<(Option<Status>, Option<String>)> {
    let path = store::get_session_path(session).await?;
    let file = match tokio::fs::File::open(path).await {
        Ok(file) => file,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok((None, None)),
        Err(e) => return Err(e.into()),
    };
    let mut lines = BufReader::new(file).lines();
    let mut last_text = None;
    while let Some(line) = lines.next_line().await? {
        let event: AgentEvent = serde_json::from_str(&line)?;
        if event.subagent.is_some() {
            continue;
        }
        if let Some((status, detail)) = outcome(&event) {
            return Ok((Some(status), detail.or(last_text)));
        }
        if let AgentEventPayload::AssistantText { text, .. } = event.payload {
            last_text = Some(text.chars().take(500).collect());
        }
    }
    Ok((None, last_text))
}

async fn recover(state: &mut State) -> Result<bool> {
    let mut dirty = false;
    for run in state
        .runs
        .iter_mut()
        .filter(|r| r.status == Status::Running)
    {
        let id = run
            .session_id
            .as_deref()
            .context("Run has no reserved session")?;
        (run.status, run.detail) = match first_turn(id).await {
            Ok((Some(status), detail)) => (status, detail),
            Ok((None, _)) => (
                Status::Interrupted,
                Some("Server stopped before the turn finished.".into()),
            ),
            Err(error) => (
                Status::Interrupted,
                Some(format!(
                    "Could not verify the turn after restart: {error:#}"
                )),
            ),
        };
        if store::get_session_index_item(id).await?.is_none() {
            run.session_id = None;
        }
        dirty = true;
    }
    Ok(dirty)
}

/// Recover claims before exposing commands or issuing a new scheduled run.
pub(crate) async fn start(home: &Path, sink: Sink) -> Result<()> {
    let path = home.join("automations.json");
    let mut state: State = store::read_json(&path).await?;
    if recover(&mut state).await? {
        persist(&path, &state)?;
    }
    let (completions, mut outcomes) = mpsc::unbounded_channel();
    SERVICE
        .set(Service {
            path,
            state: Mutex::new(state),
            completions,
            sink: sink.clone(),
        })
        .map_err(|_| anyhow!("Scheduler already started"))?;
    let service = service()?;
    tokio::spawn(async move {
        while let Some((session, status, detail)) = outcomes.recv().await {
            while let Err(e) = service.finish(&session, status, detail.clone()).await {
                eprintln!("[automation completion] {e:#}");
                tokio::time::sleep(Duration::from_secs(2)).await;
            }
        }
    });
    let started = Utc::now();
    tokio::spawn(async move {
        let mut previous = started;
        let mut cutoff = started;
        loop {
            let now = Utc::now();
            if now.signed_duration_since(previous).num_seconds() > 5 {
                cutoff = now;
            }
            let due: Vec<_> = service
                .state
                .lock()
                .await
                .automations
                .iter()
                .filter(|a| a.enabled && a.next_run.is_some_and(|t| t <= now))
                .map(|a| a.id.clone())
                .collect();
            for id in due {
                let claim = service
                    .update(|s| {
                        s.claim(
                            &id,
                            now,
                            Trigger::Timer {
                                available_since: cutoff,
                            },
                        )
                    })
                    .await;
                match claim {
                    Ok(Some(job)) => launch(job, sink.clone()),
                    Ok(None) => {}
                    Err(e) => eprintln!("[automation claim] {e:#}"),
                }
            }
            previous = now;
            tokio::time::sleep(Duration::from_secs(1)).await;
        }
    });
    Ok(())
}

async fn attached(project: &str) -> Result<()> {
    ensure!(
        crate::projects::read_projects()
            .await?
            .iter()
            .any(|p| p.path == project),
        "Project is no longer attached."
    );
    ensure!(
        Path::new(project).is_dir(),
        "Project folder is unavailable."
    );
    Ok(())
}

async fn dispatch(spec: Spec, session_id: &str, sink: &Sink) -> Result<()> {
    attached(&spec.project).await?;
    ensure!(
        spec.harness.controls().modes.contains(&spec.stance),
        "Agent no longer supports this automation's stance."
    );
    let model = if spec.model.is_unset() {
        if spec.harness == Harness::Codex {
            crate::harness::codex::models::default_model().await
        } else {
            crate::models::default_model_for(spec.harness).unwrap_or_default()
        }
    } else {
        spec.model
    };
    let outcome = session::manager()
        .send_automation(
            session_id,
            &spec.prompt,
            &spec.project,
            &spec.name,
            spec.harness,
            model,
            spec.effort,
            spec.stance,
            sink,
        )
        .await?;
    if let Some(snapshot) = outcome.snapshot {
        sink.emit(orchestration::SESSION_CREATED, &snapshot.index_item)?;
    }
    Ok(())
}

fn launch((spec, session): Job, sink: Sink) {
    if let Some(trigger) = &spec.board {
        crate::board::run_changed(&trigger.channel);
    }
    tokio::spawn(async move {
        if let Err(error) = dispatch(spec, &session, &sink).await {
            let service = SERVICE.get().unwrap();
            let item = store::get_session_index_item(&session).await;
            if let Ok(Some(item)) = &item {
                let _ = sink.emit(orchestration::SESSION_CREATED, item);
            }
            let missing = matches!(item, Ok(None));
            while let Err(e) = service
                .update(|s| {
                    if let Some(run) = s.active(&session) {
                        run.status = Status::Failed;
                        run.detail = Some(format!("{error:#}"));
                        if missing {
                            run.session_id = None;
                        }
                    }
                    Ok(())
                })
                .await
            {
                eprintln!("[automation dispatch record] {e:#}");
                tokio::time::sleep(Duration::from_secs(2)).await;
            }
        }
    });
}

/// Join durable run outcomes with the same live approvals the session can answer.
pub(crate) async fn list() -> Result<State, Fail> {
    let mut view = service()?.state.lock().await.clone();
    for a in &mut view.automations {
        if let Some(board) = &mut a.board {
            board.handled.clear();
        }
        if a.spec.board.is_some() {
            a.live = Some(crate::board::live(&a.id));
        }
    }
    if view.runs.is_empty() {
        return Ok(view);
    }
    let index = store::cached_index().await?;
    let sessions: std::collections::HashSet<_> =
        index.iter().map(|item| item.session_id.as_str()).collect();
    for run in &mut view.runs {
        if run
            .session_id
            .as_ref()
            .is_some_and(|id| !sessions.contains(id.as_str()))
        {
            run.session_id = None;
        }
        if run.status == Status::Running
            && run
                .session_id
                .as_deref()
                .is_some_and(|id| crate::serve::HUB.awaiting_input(id))
        {
            run.status = Status::NeedsApproval;
        }
        if let Some(board) = &mut run.board {
            board.lease = None;
        }
    }
    Ok(view)
}

async fn ensure_agent_available(harness: Harness) -> Result<()> {
    ensure!(
        crate::binpath::agent_available(harness).await,
        "{} isn't installed on this machine.",
        harness.label()
    );
    Ok(())
}

/// Editing the prompt or agent preserves the schedule cursor.
pub(crate) async fn save(id: Option<String>, spec: Spec) -> Result<String, Fail> {
    attached(&spec.project).await?;
    ensure_agent_available(spec.harness).await?;
    if let Some(trigger) = &spec.board {
        crate::board::prepare(trigger).await?;
    }
    let id = save_in(service()?, &crate::board::archive::refuse_archived, id, spec).await?;
    crate::board::reconcile();
    Ok(id)
}

/// The store write of [`save`]. The archived check runs under the store's lock: one
/// run before `prepare`'s await let a save queued behind an archive land after the
/// archive's pass found nothing to pause.
async fn save_in(service: &Service, refuse: &(dyn Fn(&str) -> Result<()> + Send + Sync), id: Option<String>, spec: Spec) -> Result<String> {
    service
        .update(|state| {
            if let Some(trigger) = &spec.board {
                refuse(trigger.channel.trim().trim_end_matches('/'))?;
            }
            state.save(id, spec, Utc::now())
        })
        .await
}

/// Resuming a recurring schedule starts at its next future occurrence.
pub(crate) async fn enable(id: String, enabled: bool) -> Result<(), Fail> {
    service()?
        .update(|s| {
            if enabled {
                if let Some(channel) = s.automation(&id)?.spec.board.as_ref().map(|t| t.channel.clone()) {
                    crate::board::archive::refuse_archived(&channel)?;
                }
            }
            s.enable(&id, enabled, Utc::now())
        })
        .await?;
    crate::board::reconcile();
    Ok(())
}

/// Session transcripts outlive their automation.
pub(crate) async fn delete(id: String) -> Result<(), Fail> {
    service()?
        .update(|s| {
            s.automation(&id)?;
            s.automations.retain(|a| a.id != id);
            s.runs.retain(|r| r.automation_id != id);
            Ok(())
        })
        .await?;
    crate::board::reconcile();
    Ok(())
}

/// Manual triggers share the active-run lock while leaving the clock alone.
pub(crate) async fn run_now(id: String, sink: Sink) -> Result<(), Fail> {
    if let Some(job) = service()?
        .update(|s| s.claim(&id, Utc::now(), Trigger::Manual))
        .await?
    {
        launch(job, sink);
    }
    Ok(())
}

/// An automation whose Board trigger names a channel: what the delete confirm lists.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ChannelUser {
    pub id: String,
    pub name: String,
    pub channel: String,
    pub enabled: bool,
    pub paused_for: Option<ChannelPause>,
}

/// Every automation with a Board trigger, enabled or not.
pub(crate) async fn board_triggered() -> Vec<ChannelUser> {
    let Some(service) = SERVICE.get() else { return vec![] };
    let state = service.state.lock().await;
    state
        .automations
        .iter()
        .filter_map(|a| {
            Some(ChannelUser {
                id: a.id.clone(),
                name: a.spec.name.clone(),
                channel: a.spec.board.as_ref()?.channel.clone(),
                enabled: a.enabled,
                paused_for: a.paused_for.clone(),
            })
        })
        .collect()
}

/// Pauses every enabled automation triggered by `channel`, noting why. Answers
/// the ones it paused.
/// `still` is asked under the store's lock, right before anything changes: an archive
/// that a Restore overtook pauses nothing.
pub(crate) async fn pause_for_channel(channel: &str, still: &(dyn Fn() -> bool + Send + Sync)) -> Result<Vec<ChannelUser>> {
    let service = loaded()?;
    if !uses_channel(channel).await? {
        return Ok(vec![]);
    }
    let now = Utc::now();
    let paused = service
        .update(|s| {
            let mut paused = vec![];
            if !still() {
                return Ok(paused);
            }
            for a in s.automations.iter_mut().filter(|a| a.enabled && a.spec.board.as_ref().is_some_and(|t| t.channel == channel)) {
                a.enabled = false;
                a.paused_for = Some(ChannelPause { channel: channel.to_owned(), at: now });
                paused.push(ChannelUser { id: a.id.clone(), name: a.spec.name.clone(), channel: channel.to_owned(), enabled: false, paused_for: a.paused_for.clone() });
            }
            Ok(paused)
        })
        .await?;
    if !paused.is_empty() {
        crate::board::reconcile();
    }
    Ok(paused)
}

/// Whether an enabled automation runs on `channel`.
/// Whether an enabled automation runs on `channel`. An error, never `false`, while the
/// automations store hasn't loaded, for the reason `atoms::uses_channel` gives.
pub(crate) async fn uses_channel(channel: &str) -> Result<bool> {
    let service = loaded()?;
    Ok(service.state.lock().await.automations.iter().any(|a| a.enabled && a.spec.board.as_ref().is_some_and(|t| t.channel == channel)))
}

fn loaded() -> Result<&'static Service> {
    SERVICE.get().context("Automations haven't loaded yet, or couldn't start")
}

/// A Board trigger as the listener needs it.
pub(crate) struct Subscription {
    pub id: String,
    pub trigger: BoardTrigger,
    pub cursor: Option<String>,
}

/// Every enabled automation with a Board trigger.
pub(crate) async fn subscriptions() -> Vec<Subscription> {
    let Some(service) = SERVICE.get() else { return vec![] };
    let state = service.state.lock().await;
    state
        .automations
        .iter()
        .filter(|a| a.enabled)
        .filter_map(|a| {
            Some(Subscription {
                id: a.id.clone(),
                trigger: a.spec.board.clone()?,
                cursor: a.board.as_ref().and_then(|b| b.cursor.clone()),
            })
        })
        .collect()
}

/// Hands one followed event to its automation, launching a run when it starts one.
pub(crate) async fn deliver(id: &str, event: &Event, me: &str, link: &str) -> Result<Delivery> {
    let service = service()?;
    let (delivery, job) = service.update(|s| s.deliver(id, event, me, link, Utc::now())).await?;
    if let Some(job) = job {
        launch(job, service.sink.clone());
    }
    Ok(delivery)
}

/// Moves a trigger's cursor past events that started nothing, written lazily by the listener.
pub(crate) async fn advance(id: &str, cursor: &str) -> Result<()> {
    service()?
        .update(|s| {
            s.automation(id)?.board.get_or_insert_default().cursor = Some(cursor.to_owned());
            Ok(())
        })
        .await
}

pub(crate) async fn is_busy(id: &str) -> bool {
    match SERVICE.get() {
        Some(service) => service.state.lock().await.busy(id),
        None => true,
    }
}

/// Starts a run for a claimed task, or answers false where the worker should give it back.
pub(crate) async fn start_task(id: &str, claimed: &Claimed, link: &str) -> Result<Option<String>> {
    let service = service()?;
    let job = service.update(|s| s.claim_task(id, claimed, link, Utc::now())).await?;
    Ok(job.map(|job| {
        let session = job.1.clone();
        launch(job, service.sink.clone());
        session
    }))
}

/// Whether the run in `session` is still going, which is what keeps a lease renewed.
pub(crate) async fn running(session: &str) -> bool {
    match SERVICE.get() {
        Some(service) => service.state.lock().await.runs.iter().any(|r| {
            r.session_id.as_deref() == Some(session) && r.status == Status::Running
        }),
        None => false,
    }
}

pub(crate) struct BoardRun {
    pub id: String,
    pub message_id: String,
    pub reply_id: Option<String>,
    pub session_id: Option<String>,
    pub detail: Option<String>,
    pub task: bool,
}

/// Runs already associated with a Board message, in their saved order.
pub(crate) async fn board_runs() -> Vec<BoardRun> {
    let Some(service) = SERVICE.get() else { return vec![] };
    service.state.lock().await.runs.iter().filter_map(|run| {
        let board = run.board.as_ref()?;
        Some(BoardRun {
            id: run.id.clone(),
            message_id: board.message_id.clone(),
            reply_id: board.reply_id.clone(),
            session_id: run.session_id.clone(),
            detail: run.detail.clone(),
            task: board.task,
        })
    }).collect()
}

/// A finished Board run whose reply, completion or release is not done yet.
pub(crate) struct Unsettled {
    pub run_id: String,
    pub trigger: Option<BoardTrigger>,
    pub board: RunBoard,
    pub succeeded: bool,
    /// Someone stopped it: its task is held rather than given back.
    pub stopped: bool,
    /// Its claim ended while it ran, so the run was stopped and nothing it made is posted.
    pub lease_lost: bool,
    pub detail: Option<String>,
    pub session_id: Option<String>,
    pub title: String,
}

pub(crate) async fn unsettled() -> Vec<Unsettled> {
    let Some(service) = SERVICE.get() else { return vec![] };
    service.state.lock().await.unsettled()
}

/// Records what Carbon did on Board after a run, so it is never done twice.
pub(crate) async fn settled(run_id: &str, reply_id: Option<String>, note: Option<String>, held: bool) -> Result<()> {
    let channel = service()?
        .update(|s| {
            let Some(board) = s.runs.iter_mut().find(|r| r.id == run_id).and_then(|r| r.board.as_mut()) else {
                return Ok(None);
            };
            board.settled = true;
            board.reply_id = reply_id.or(board.reply_id.take());
            board.note = note;
            board.held = held;
            // Spent: nothing after settlement may write with this claim.
            board.lease = None;
            Ok(Some(board.channel.clone()))
        })
        .await?;
    if let Some(channel) = channel {
        crate::board::run_changed(&channel);
    }
    Ok(())
}

/// The task a stopped run holds, if it still holds one.
pub(crate) async fn held_task(run_id: &str) -> Result<String> {
    let state = service()?.state.lock().await;
    let board = state.runs.iter().find(|r| r.id == run_id).and_then(|r| r.board.as_ref()).filter(|b| b.held);
    board.map(|b| b.message_id.clone()).context("That run holds no task.")
}

/// Marks a stopped run's task no longer held, once Board shows the hold gone.
pub(crate) async fn unheld(run_id: &str, note: &str) -> Result<()> {
    service()?
        .update(|s| {
            if let Some(board) = s.runs.iter_mut().find(|r| r.id == run_id).and_then(|r| r.board.as_mut()) {
                board.held = false;
                board.note = Some(format!("{} {note}", board.note.as_deref().unwrap_or_default()).trim().to_owned());
            }
            Ok(())
        })
        .await
}

/// Every run still holding a task, as (run, task), for reconciling against Board.
pub(crate) async fn held_runs() -> Vec<(String, String)> {
    let Some(service) = SERVICE.get() else { return vec![] };
    let state = service.state.lock().await;
    state.runs.iter().filter_map(|r| r.board.as_ref().filter(|b| b.held).map(|b| (r.id.clone(), b.message_id.clone()))).collect()
}

/// Records that someone asked the run in `session` to stop. A no-op for a session no
/// automation runs.
pub(crate) async fn request_stop(session: &str) -> Result<()> {
    let Some(service) = SERVICE.get() else { return Ok(()) };
    if !service.state.lock().await.runs.iter().any(|r| r.status == Status::Running && r.session_id.as_deref() == Some(session)) {
        return Ok(());
    }
    service.update(|s| Ok(s.request_stop(session))).await.map(|_| ())
}

/// Records that the board ended the claim of the run in `session`.
pub(crate) async fn lose_lease(session: &str) -> Result<()> {
    service()?.update(|s| Ok(s.lose_lease(session))).await
}

/// The text of a run's first turn, whole: what a reply or a task's result carries.
pub(crate) async fn result_text(session: &str) -> Option<String> {
    let path = store::get_session_path(session).await.ok()?;
    let file = tokio::fs::File::open(path).await.ok()?;
    let mut lines = BufReader::new(file).lines();
    let mut last_text = None;
    while let Ok(Some(line)) = lines.next_line().await {
        let Ok(event) = serde_json::from_str::<AgentEvent>(&line) else { continue };
        if event.subagent.is_some() {
            continue;
        }
        match event.payload {
            AgentEventPayload::TurnCompleted { final_text, .. } => {
                return final_text.filter(|t| !t.trim().is_empty()).or(last_text);
            }
            AgentEventPayload::AssistantText { text, .. } => last_text = Some(text),
            _ => {}
        }
    }
    last_text
}

/// What `carbon automation new|edit` sets, already resolved against the caller.
/// `None` keeps the automation's own value on an edit.
#[derive(Default)]
pub(crate) struct Change {
    pub name: Option<String>,
    pub prompt: Option<String>,
    pub project: Option<String>,
    pub harness: Option<Harness>,
    pub model: Option<ModelId>,
    pub schedule: Option<String>,
    pub timezone: Option<String>,
    pub stance: Option<ApprovalPolicy>,
}

pub(crate) enum Verb {
    Run,
    Pause,
    Resume,
    Remove,
}

const WEEKDAYS: [&str; 7] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

fn parse_time(text: Option<&str>) -> Result<NaiveTime> {
    let text = text.context("Give a time as HH:MM.")?;
    NaiveTime::parse_from_str(text, "%H:%M")
        .or_else(|_| NaiveTime::parse_from_str(text, "%H:%M:%S"))
        .with_context(|| format!("{text:?} is not a time — write HH:MM."))
}

/// Minutes in `6h`, `30m`, `1.5h` or `90 minutes`.
fn parse_every(amount: &str, unit: Option<&str>) -> Result<(u32, bool)> {
    let split = amount
        .find(|c: char| !(c.is_ascii_digit() || c == '.'))
        .unwrap_or(amount.len());
    let (number, suffix) = amount.split_at(split);
    let (suffix, took_unit) = match (suffix, unit) {
        ("", Some(unit)) => (unit, true),
        (suffix, _) => (suffix, false),
    };
    let scale = match suffix {
        "m" | "min" | "mins" | "minute" | "minutes" => 1.0,
        "h" | "hr" | "hrs" | "hour" | "hours" => 60.0,
        _ => bail!("Write the interval as minutes or hours, like `30m` or `6h`."),
    };
    let value: f64 = number
        .parse()
        .map_err(|_| anyhow!("{amount:?} is not a number of minutes or hours."))?;
    Ok(((value * scale).round() as u32, took_unit))
}

/// The schedule text `carbon automation` takes: `every 6h from 00:00`,
/// `every 30m`, `daily 09:00`, `weekdays 09:00`, `weekly mon 09:00` or
/// `once 2026-12-02 09:00`. [`describe`] writes the same shapes back.
pub(crate) fn parse_schedule(text: &str, timezone: String) -> Result<Schedule> {
    let lower = text.to_lowercase();
    let words: Vec<&str> = lower.split_whitespace().filter(|w| *w != "at").collect();
    let mut schedule = Schedule {
        frequency: Frequency::Daily,
        timezone,
        time: NaiveTime::MIN,
        date: None,
        weekday: None,
        every: None,
    };
    match words.as_slice() {
        ["every", amount, rest @ ..] => {
            let (minutes, took_unit) = parse_every(amount, rest.first().copied())?;
            let rest = if took_unit { &rest[1..] } else { rest };
            schedule.frequency = Frequency::Interval;
            schedule.every = Some(minutes);
            match rest {
                [] => {}
                ["from", time] => schedule.time = parse_time(Some(time))?,
                _ => bail!("After the interval, only `from HH:MM` is understood."),
            }
        }
        ["daily", time] => schedule.time = parse_time(Some(time))?,
        ["weekdays", time] => {
            schedule.frequency = Frequency::Weekdays;
            schedule.time = parse_time(Some(time))?;
        }
        ["weekly", day, time] => {
            let index = WEEKDAYS
                .iter()
                .position(|d| day.len() >= 3 && d.starts_with(&day[..3]))
                .with_context(|| format!("{day:?} is not a weekday."))?;
            schedule.frequency = Frequency::Weekly;
            schedule.weekday = Some(index as u32);
            schedule.time = parse_time(Some(time))?;
        }
        ["once", date, time] => {
            schedule.frequency = Frequency::Once;
            schedule.date = Some(
                date.parse()
                    .with_context(|| format!("{date:?} is not a date — write YYYY-MM-DD."))?,
            );
            schedule.time = parse_time(Some(time))?;
        }
        _ => bail!(
            "Write the schedule as `every 6h from 00:00`, `every 30m`, `daily 09:00`, \
             `weekdays 09:00`, `weekly mon 09:00` or `once 2026-12-02 09:00`."
        ),
    }
    Ok(schedule)
}

/// A schedule in the words [`parse_schedule`] reads.
pub(crate) fn describe(schedule: &Schedule) -> String {
    let time = schedule.time.format("%H:%M");
    match schedule.frequency {
        Frequency::Interval => {
            let every = schedule.every.unwrap_or(0);
            let amount = match every % 60 {
                0 => format!("{}h", every / 60),
                _ => format!("{every}m"),
            };
            match schedule.time == NaiveTime::MIN {
                true => format!("every {amount}"),
                false => format!("every {amount} from {time}"),
            }
        }
        Frequency::Daily => format!("daily {time}"),
        Frequency::Weekdays => format!("weekdays {time}"),
        Frequency::Weekly => format!(
            "weekly {} {time}",
            WEEKDAYS[schedule.weekday.unwrap_or(0) as usize % 7]
        ),
        Frequency::Once => format!(
            "once {} {time}",
            schedule.date.map(|d| d.to_string()).unwrap_or_default()
        ),
    }
}

/// The server's own IANA zone, for a schedule given none. macOS and most Linux
/// point `/etc/localtime` into the zoneinfo tree, which names it.
pub(crate) fn local_timezone() -> String {
    #[cfg(windows)]
    let named = std::env::var("TZ").ok().filter(|zone| zone.parse::<Tz>().is_ok()).or_else(|| iana_time_zone::get_timezone().ok());
    #[cfg(not(windows))]
    let named = std::fs::read_link("/etc/localtime")
        .ok()
        .and_then(|p| {
            let p = p.to_string_lossy().into_owned();
            p.split_once("zoneinfo/").map(|(_, zone)| zone.to_owned())
        })
        .or_else(|| std::env::var("TZ").ok());
    named
        .filter(|zone| zone.parse::<Tz>().is_ok())
        .unwrap_or_else(|| "UTC".into())
}

impl State {
    /// An automation by id, unique id prefix or exact name, so an agent can
    /// name one the way the reader would.
    fn find(&self, key: &str) -> Result<&Automation> {
        if let Some(a) = self.automations.iter().find(|a| a.id == key) {
            return Ok(a);
        }
        let by_prefix: Vec<_> = self
            .automations
            .iter()
            .filter(|a| key.len() >= 4 && a.id.starts_with(key))
            .collect();
        let by_name: Vec<_> = self
            .automations
            .iter()
            .filter(|a| a.spec.name.eq_ignore_ascii_case(key.trim()))
            .collect();
        match (by_prefix.as_slice(), by_name.as_slice()) {
            ([one], _) | ([], [one]) => Ok(one),
            ([], []) => bail!("no automation {key:?} — `carbon automation ls` lists them"),
            _ => bail!("{key:?} names several automations — use its id"),
        }
    }

    fn view(&self, a: &Automation) -> serde_json::Value {
        let last = self.runs.iter().rev().find(|r| r.automation_id == a.id);
        serde_json::json!({
            "id": a.id,
            "name": a.spec.name,
            "enabled": a.enabled,
            "pausedFor": a.paused_for,
            "schedule": describe(&a.spec.schedule),
            "timezone": a.spec.schedule.timezone,
            "nextRun": a.next_run,
            "harness": a.spec.harness.wire_name(),
            "model": a.spec.model.as_str(),
            "permissionMode": a.spec.stance.as_arg(),
            "effort": a.spec.effort.map(Effort::as_arg),
            "project": a.spec.project,
            "prompt": a.spec.prompt,
            "lastRun": last.map(|r| serde_json::json!({
                "status": r.status,
                "at": r.at,
                "detail": r.detail,
                "sessionId": r.session_id,
            })),
        })
    }
}

impl Spec {
    fn apply(&mut self, change: Change) -> Result<()> {
        if let Some(timezone) = change.timezone.clone() {
            self.schedule.timezone = timezone;
        }
        if let Some(text) = change.schedule {
            self.schedule = parse_schedule(&text, self.schedule.timezone.clone())?;
        }
        if let Some(name) = change.name {
            self.name = name;
        }
        if let Some(prompt) = change.prompt {
            self.prompt = prompt;
        }
        if let Some(project) = change.project {
            self.project = project;
        }
        // The CLI takes no effort, so one set in the editor goes with the model it was picked for.
        if change.harness.is_some_and(|h| h != self.harness) || change.model.as_ref().is_some_and(|m| *m != self.model) {
            self.effort = None;
        }
        if let Some(harness) = change.harness {
            self.harness = harness;
        }
        if let Some(model) = change.model {
            self.model = model;
        }
        if let Some(stance) = change.stance {
            self.stance = stance;
        }
        Ok(())
    }
}

/// The agent an automation runs, so an edit switching agents can pick a model for the new one.
/// An automation's id, agent and stance, for an edit to judge against.
pub(crate) async fn agent_of(key: &str) -> Result<(String, Harness, ApprovalPolicy)> {
    let state = service()?.state.lock().await;
    let a = state.find(key)?;
    Ok((a.id.clone(), a.spec.harness, a.spec.stance))
}

/// Every automation on this server, with its last run, for `carbon automation ls`.
pub(crate) async fn cli_list() -> Result<serde_json::Value> {
    let state = list().await.map_err(|e| anyhow!("{}", e.0))?;
    let rows: Vec<_> = state.automations.iter().map(|a| state.view(a)).collect();
    Ok(serde_json::json!({ "automations": rows }))
}

async fn checked_save(id: Option<String>, spec: Spec) -> Result<serde_json::Value> {
    // The schedule is what the caller just typed, so its mistake is named first.
    spec.schedule.preview(Utc::now())?;
    attached(&spec.project).await?;
    ensure_agent_available(spec.harness).await?;
    let service = service()?;
    let id = service
        .update(|state| state.save(id, spec, Utc::now()))
        .await?;
    let state = service.state.lock().await;
    Ok(state.view(state.find(&id)?))
}

/// `carbon automation new`. Project, agent and model arrive resolved; the
/// name falls back to the prompt's first line and the stance to asking.
pub(crate) async fn create_from(change: Change) -> Result<serde_json::Value> {
    let prompt = change.prompt.clone().context("an automation needs a prompt")?;
    let text = change
        .schedule
        .clone()
        .context("an automation needs --schedule, like `every 6h` or `daily 09:00`")?;
    let timezone = change.timezone.clone().unwrap_or_else(local_timezone);
    let name = change.name.clone().unwrap_or_else(|| {
        prompt.trim().lines().next().unwrap_or("").chars().take(60).collect()
    });
    let mut spec = Spec {
        name,
        prompt,
        project: change.project.clone().context("an automation needs a project")?,
        harness: change.harness.context("an automation needs an agent")?,
        model: change.model.clone().unwrap_or_default(),
        schedule: parse_schedule(&text, timezone)?,
        stance: ApprovalPolicy::Manual,
        effort: None,
        board: None,
    };
    spec.apply(Change {
        schedule: None,
        timezone: None,
        ..change
    })?;
    checked_save(None, spec).await
}

/// `carbon automation edit`: only what was given changes, and the schedule's
/// cursor moves only when the schedule did.
pub(crate) async fn edit_from(key: &str, change: Change) -> Result<serde_json::Value> {
    let (id, mut spec) = {
        let state = service()?.state.lock().await;
        let a = state.find(key)?;
        (a.id.clone(), a.spec.clone())
    };
    spec.apply(change)?;
    checked_save(Some(id), spec).await
}

/// `carbon automation run|pause|resume|rm`, answering with the automation as
/// it stands after — or as it stood, for one removed.
pub(crate) async fn act(key: &str, verb: Verb, sink: &Sink) -> Result<serde_json::Value> {
    let service = service()?;
    let (id, before) = {
        let state = service.state.lock().await;
        let a = state.find(key)?;
        (a.id.clone(), state.view(a))
    };
    let failed = |e: Fail| anyhow!("{}", e.0);
    match verb {
        Verb::Run => run_now(id.clone(), sink.clone()).await.map_err(failed)?,
        Verb::Pause => enable(id.clone(), false).await.map_err(failed)?,
        Verb::Resume => enable(id.clone(), true).await.map_err(failed)?,
        Verb::Remove => {
            delete(id).await.map_err(failed)?;
            return Ok(before);
        }
    }
    let state = service.state.lock().await;
    Ok(state.view(state.find(&id)?))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn at(s: &str) -> Instant {
        s.parse().unwrap()
    }
    fn schedule(frequency: Frequency) -> Schedule {
        Schedule {
            frequency,
            timezone: "Europe/Paris".into(),
            time: NaiveTime::from_hms_opt(2, 30, 0).unwrap(),
            date: None,
            weekday: Some(6),
            every: None,
        }
    }
    fn spec(schedule: Schedule) -> Spec {
        Spec {
            name: "Report".into(),
            project: "/fixture".into(),
            prompt: "Write a report".into(),
            harness: Harness::ClaudeCode,
            model: ModelId::new("opus"),
            schedule,
            stance: ApprovalPolicy::Manual,
            effort: None,
            board: None,
        }
    }

    #[test]
    fn recurring_wall_clock_handles_gaps_folds_and_weekends() {
        let daily = schedule(Frequency::Daily);
        assert_eq!(
            daily.preview(at("2026-03-28T02:00:00Z")).unwrap(),
            at("2026-03-30T00:30:00Z")
        );
        assert_eq!(
            daily.preview(at("2026-10-24T10:00:00Z")).unwrap(),
            at("2026-10-25T00:30:00Z")
        );
        assert_eq!(
            daily.preview(at("2026-10-25T00:30:00Z")).unwrap(),
            at("2026-10-26T01:30:00Z")
        );
        assert_eq!(
            schedule(Frequency::Weekdays)
                .preview(at("2026-03-27T10:00:00Z"))
                .unwrap(),
            at("2026-03-30T00:30:00Z")
        );
        assert_eq!(
            schedule(Frequency::Weekly)
                .preview(at("2026-03-28T10:00:00Z"))
                .unwrap(),
            at("2026-04-05T00:30:00Z")
        );
    }

    #[test]
    fn interval_slots_restart_each_day_and_skip_dst_gaps() {
        let mut hourly = schedule(Frequency::Interval);
        hourly.time = NaiveTime::from_hms_opt(0, 0, 0).unwrap();
        hourly.every = Some(360);
        // Paris is UTC+1 in November: slots at 00, 06, 12, 18 local.
        assert_eq!(
            hourly.preview(at("2026-11-30T05:00:00Z")).unwrap(),
            at("2026-11-30T11:00:00Z")
        );
        assert_eq!(
            hourly.preview(at("2026-11-30T17:00:00Z")).unwrap(),
            at("2026-11-30T23:00:00Z")
        );
        hourly.every = Some(300);
        hourly.time = NaiveTime::from_hms_opt(7, 15, 0).unwrap();
        // 02:15, 07:15 … 22:15, then 02:15 the next day rather than 03:15.
        assert_eq!(
            hourly.preview(at("2026-11-30T21:20:00Z")).unwrap(),
            at("2026-12-01T01:15:00Z")
        );
        hourly.every = Some(60);
        hourly.time = NaiveTime::from_hms_opt(0, 30, 0).unwrap();
        // 02:30 does not exist on 29 March in Paris.
        assert_eq!(
            hourly.preview(at("2026-03-29T00:45:00Z")).unwrap(),
            at("2026-03-29T01:30:00Z")
        );
        hourly.every = Some(45);
        hourly.time = NaiveTime::from_hms_opt(0, 10, 0).unwrap();
        // 00:10, 00:55, 01:40 local.
        assert_eq!(
            hourly.preview(at("2026-11-30T00:00:00Z")).unwrap(),
            at("2026-11-30T00:40:00Z")
        );
        for every in [None, Some(4), Some(721)] {
            hourly.every = every;
            assert!(hourly.preview(at("2026-11-30T00:00:00Z")).is_err());
        }
    }

    #[test]
    fn schedule_text_round_trips_and_refuses_what_it_cannot_read() {
        for text in [
            "every 6h",
            "every 30m from 00:10",
            "every 90m from 07:15",
            "daily 09:00",
            "weekdays 18:30",
            "weekly sun 08:00",
            "once 2026-12-02 09:00",
        ] {
            let parsed = parse_schedule(text, "Europe/Paris".into()).unwrap();
            assert_eq!(describe(&parsed), text);
        }
        let loose = parse_schedule("Every 1.5 hours from 6:00", "UTC".into()).unwrap();
        assert_eq!(describe(&loose), "every 90m from 06:00");
        assert_eq!(
            describe(&parse_schedule("weekly Monday at 9:05", "UTC".into()).unwrap()),
            "weekly mon 09:05"
        );
        for bad in ["hourly", "every 6", "every six hours", "daily", "weekly 09:00", "once tomorrow 09:00", "every 6h at 09:00"] {
            assert!(parse_schedule(bad, "UTC".into()).is_err(), "{bad}");
        }
        assert!(local_timezone().parse::<Tz>().is_ok());
    }

    #[test]
    fn automations_are_found_by_id_prefix_or_name() {
        let now = at("2026-11-30T00:00:00Z");
        let mut s = State::default();
        let id = s.save(None, spec(schedule(Frequency::Daily)), now).unwrap();
        let mut other = spec(schedule(Frequency::Daily));
        other.name = "Clear build output".into();
        let second = s.save(None, other, now).unwrap();
        assert_eq!(s.find(&id).unwrap().id, id);
        assert_eq!(s.find("clear BUILD output").unwrap().id, second);
        assert_eq!(s.find(&second[..second.len() - 4]).unwrap().id, second);
        // Both ids share their timestamp prefix, so a short one is ambiguous.
        assert!(s.find(&id[..6]).is_err());
        assert!(s.find("nothing").is_err());
    }

    #[test]
    fn an_edit_changes_only_what_it_names() {
        let mut spec = spec(schedule(Frequency::Daily));
        spec.apply(Change {
            schedule: Some("every 6h".into()),
            stance: Some(ApprovalPolicy::BypassPermissions),
            ..Change::default()
        })
        .unwrap();
        assert_eq!(spec.schedule.frequency, Frequency::Interval);
        assert_eq!(spec.schedule.timezone, "Europe/Paris");
        assert_eq!(spec.prompt, "Write a report");
        assert_eq!(spec.stance, ApprovalPolicy::BypassPermissions);
        spec.apply(Change { timezone: Some("UTC".into()), ..Change::default() }).unwrap();
        assert_eq!(spec.schedule.every, Some(360));
        assert_eq!(spec.schedule.timezone, "UTC");
    }

    #[test]
    fn effort_survives_an_edit_but_not_a_model_change() {
        let mut spec = spec(schedule(Frequency::Daily));
        spec.effort = Some(Effort::High);
        spec.apply(Change { prompt: Some("Shorter".into()), model: Some(ModelId::new("opus")), ..Change::default() }).unwrap();
        assert_eq!(spec.effort, Some(Effort::High));
        spec.apply(Change { model: Some(ModelId::new("sonnet")), ..Change::default() }).unwrap();
        assert_eq!(spec.effort, None);
    }

    #[test]
    fn effort_reads_absent_or_unknown_as_the_agent_default() {
        let mut value = serde_json::to_value(spec(schedule(Frequency::Daily))).unwrap();
        assert!(value.get("effort").is_none(), "an unset effort is not written");
        let read = |v: &serde_json::Value| serde_json::from_value::<Spec>(v.clone()).unwrap().effort;
        assert_eq!(read(&value), None);
        value["effort"] = "xhigh".into();
        assert_eq!(read(&value), Some(Effort::Xhigh));
        value["effort"] = "hyper".into();
        assert_eq!(read(&value), None);
        value["effort"] = serde_json::Value::Null;
        assert_eq!(read(&value), None);
    }

    #[test]
    fn run_history_keeps_the_newest_finished_runs_and_every_running_one() {
        let now = at("2026-11-30T00:00:00Z");
        let mut s = State::default();
        let id = s.save(None, spec(schedule(Frequency::Daily)), now).unwrap();
        let other = s.save(None, spec(schedule(Frequency::Daily)), now).unwrap();
        s.claim(&other, now, Trigger::Manual).unwrap();
        for _ in 0..KEPT_RUNS + 5 {
            let (_, session) = s.claim(&id, now, Trigger::Manual).unwrap().unwrap();
            s.active(&session).unwrap().status = Status::Succeeded;
        }
        let first_kept = s.runs.iter().find(|r| r.automation_id == id).unwrap().id.clone();
        s.claim(&id, now, Trigger::Manual).unwrap();
        let mine: Vec<_> = s.runs.iter().filter(|r| r.automation_id == id).collect();
        assert_eq!(mine.len(), KEPT_RUNS + 1);
        assert_eq!(mine.last().unwrap().status, Status::Running);
        assert_ne!(mine[0].id, first_kept);
        assert!(s.runs.iter().any(|r| r.automation_id == other));
    }

    #[test]
    fn stance_defaults_to_manual_and_must_be_honoured() {
        let mut saved = serde_json::to_value(spec(schedule(Frequency::Daily))).unwrap();
        saved.as_object_mut().unwrap().remove("stance");
        let old: Spec = serde_json::from_value(saved).unwrap();
        assert_eq!(old.stance, ApprovalPolicy::Manual);
        let now = at("2026-11-30T00:00:00Z");
        let mut bypass = spec(schedule(Frequency::Daily));
        bypass.stance = ApprovalPolicy::BypassPermissions;
        assert!(State::default().save(None, bypass, now).is_ok());
        let mut pi = spec(schedule(Frequency::Daily));
        pi.harness = Harness::Pi;
        assert!(State::default().save(None, pi, now).is_err());
    }

    #[test]
    fn invalid_one_off_and_timezone_are_refused() {
        let now = at("2026-03-01T00:00:00Z");
        let mut once = schedule(Frequency::Once);
        once.date = Some("2026-03-29".parse().unwrap());
        assert!(once
            .preview(now)
            .unwrap_err()
            .to_string()
            .contains("does not exist"));
        once.date = Some("2026-02-28".parse().unwrap());
        assert!(once.preview(now).is_err());
        once.timezone = "Bad/Zone".into();
        assert!(once.next(now).is_err());
    }

    #[test]
    fn paused_manual_runs_preserve_the_cursor_and_resume_from_now() {
        let now = at("2026-11-26T00:00:00Z");
        let later = at("2026-11-29T12:00:00Z");
        let mut s = State::default();
        let id = s
            .save(None, spec(schedule(Frequency::Weekdays)), now)
            .unwrap();
        let cursor = s.automations[0].next_run;
        s.enable(&id, false, now).unwrap();
        assert!(s
            .claim(
                &id,
                later,
                Trigger::Timer {
                    available_since: later
                }
            )
            .unwrap()
            .is_none());
        let (_, session) = s.claim(&id, later, Trigger::Manual).unwrap().unwrap();
        assert!(s.runs[0].scheduled_for.is_none());
        assert!(!s.automations[0].enabled);
        assert_eq!(s.automations[0].next_run, cursor);
        assert!(s.claim(&id, later, Trigger::Manual).is_err());
        s.active(&session).unwrap().status = Status::Succeeded;
        assert_ne!(
            s.claim(&id, later, Trigger::Manual).unwrap().unwrap().1,
            session
        );
        s.enable(&id, true, later).unwrap();
        assert_eq!(
            s.automations[0].next_run.unwrap(),
            at("2026-11-30T01:30:00Z")
        );
    }

    #[test]
    fn resuming_an_expired_one_off_records_one_skip_without_dispatch() {
        let start = at("2026-03-01T00:00:00Z");
        let later = at("2026-03-03T00:00:00Z");
        let mut once = schedule(Frequency::Once);
        once.date = Some("2026-03-02".parse().unwrap());
        let mut state = State::default();
        let id = state.save(None, spec(once), start).unwrap();
        let due = state.automation(&id).unwrap().next_run;
        state.enable(&id, false, start).unwrap();
        state.enable(&id, true, later).unwrap();
        state.enable(&id, true, later).unwrap();
        assert!(state.automations[0].enabled);
        assert!(state.automations[0].next_run.is_none());
        assert_eq!(state.runs.len(), 1);
        assert_eq!(state.runs[0].scheduled_for, due);
        assert_eq!(state.runs[0].status, Status::Skipped);
        assert!(state.runs[0].session_id.is_none());
    }

    #[test]
    fn failed_turns_show_the_agent_error_or_a_readable_fallback() {
        for (text, expected) in [
            (Some("Sign in again"), "Sign in again"),
            (None, "Turn failed"),
        ] {
            let event = AgentEvent::mint(
                "test".into(),
                Harness::Codex,
                0,
                None,
                None,
                AgentEventPayload::TurnCompleted {
                    status: TurnStatus::Error,
                    stop_reason: Some("stop_sequence".into()),
                    final_text: text.map(str::to_owned),
                    usage: None,
                    duration_ms: None,
                    head: None,
                    auth_failed: false,
                },
            );
            assert_eq!(
                outcome(&event),
                Some((Status::Failed, Some(expected.into())))
            );
        }
    }

    #[test]
    fn downtime_coalesces_recurring_misses_and_claims_a_one_off_once() {
        let now = at("2026-11-20T00:00:00Z");
        let wake = at("2026-11-30T16:00:00Z");
        let mut s = State::default();
        let recurring = s.save(None, spec(schedule(Frequency::Daily)), now).unwrap();
        let mut once = schedule(Frequency::Once);
        once.date = Some("2026-11-22".parse().unwrap());
        let id = s.save(None, spec(once), now).unwrap();
        assert!(s
            .claim(
                &recurring,
                wake,
                Trigger::Timer {
                    available_since: wake
                }
            )
            .unwrap()
            .is_none());
        assert_eq!(s.runs[0].status, Status::Skipped);
        assert!(s
            .claim(
                &id,
                wake,
                Trigger::Timer {
                    available_since: wake
                }
            )
            .unwrap()
            .is_some());
        let mut restored: State = serde_json::from_slice(&serde_json::to_vec(&s).unwrap()).unwrap();
        for key in [&id, &recurring] {
            assert!(restored
                .claim(
                    key,
                    wake,
                    Trigger::Timer {
                        available_since: now
                    }
                )
                .unwrap()
                .is_none());
        }
        restored.automation(&id).unwrap().next_run = s.runs[1].scheduled_for;
        assert!(restored
            .claim(
                &id,
                wake,
                Trigger::Timer {
                    available_since: now
                }
            )
            .unwrap()
            .is_none());
        assert_eq!(restored.runs.len(), 2);
        assert_eq!(
            restored.automations[0].next_run.unwrap(),
            at("2026-12-01T01:30:00Z")
        );
    }

    #[tokio::test]
    async fn concurrent_manual_claims_and_the_timer_share_one_durable_reservation() {
        let now = at("2026-11-20T00:00:00Z");
        let mut state = State::default();
        let id = state
            .save(None, spec(schedule(Frequency::Daily)), now)
            .unwrap();
        let due = state.automations[0].next_run.unwrap();
        let root = std::env::temp_dir().join(Uuid::now_v7().to_string());
        std::fs::create_dir(&root).unwrap();
        let service = Service {
            path: root.join("automations.json"),
            state: Mutex::new(state),
            completions: mpsc::unbounded_channel().0,
            sink: Sink::new(|_, _| {}),
        };
        let manual = || service.update(|s| s.claim(&id, now, Trigger::Manual));
        let (a, b) = tokio::join!(manual(), manual());
        assert_ne!(a.is_ok(), b.is_ok());
        assert!(service
            .update(|s| s.claim(
                &id,
                due,
                Trigger::Timer {
                    available_since: now
                }
            ))
            .await
            .unwrap()
            .is_none());
        let saved: State = store::read_json(&service.path).await.unwrap();
        assert_eq!(saved.runs.len(), 2);
        assert_eq!(saved.runs[0].status, Status::Running);
        assert_eq!(saved.runs[1].status, Status::Skipped);
        assert_eq!(saved.runs[1].scheduled_for, Some(due));
        std::fs::remove_dir_all(root).unwrap();
    }

    fn worker_spec(channel: &str) -> Spec {
        let mut spec = board_spec(channel);
        let trigger = spec.board.as_mut().unwrap();
        trigger.mode = Mode::Worker;
        trigger.labels = vec!["step=fix".into()];
        spec
    }

    /// A run on a claimed task, its session and its claim.
    async fn worker_run(s: &mut State, id: &str, b: &crate::board::scratch::Scratch, text: &str) -> String {
        use crate::board::backend::Board;
        b.engine.create_task(&b.user(), &serde_json::json!({ "channel": "t/w", "text": text, "labels": { "step": "fix" } })).unwrap();
        let claimed = b.board.claim_ready("t/w", &[("step".into(), "fix".into())], Duration::ZERO).await.unwrap().unwrap();
        s.claim_task(id, &claimed, "link", Utc::now()).unwrap().expect("the worker takes it").1
    }

    /// The run a restart reads back: saved, read again, and closed as `recover` closes one
    /// whose turn never finished.
    fn restarted(s: &State) -> State {
        let mut s: State = serde_json::from_slice(&serde_json::to_vec(s).unwrap()).unwrap();
        for run in s.runs.iter_mut().filter(|r| r.status == Status::Running) {
            run.status = Status::Interrupted;
        }
        s
    }

    #[tokio::test]
    async fn only_a_stop_someone_asked_for_holds_a_task_and_a_restart_keeps_the_difference() {
        let b = crate::board::scratch::open();
        let mut s = State::default();
        let id = s.save(None, worker_spec("t/w"), Utc::now()).unwrap();

        // Stop pressed: the intent is written, then the turn ends as interrupted.
        let session = worker_run(&mut s, &id, &b, "stopped by the user").await;
        assert!(s.request_stop(&session));
        s.active(&session).unwrap().status = Status::Interrupted;
        assert!(s.runs.last().unwrap().stopped());

        // The agent's process died: the turn ends the same way, with no intent behind it.
        let session = worker_run(&mut s, &id, &b, "the agent crashed").await;
        s.active(&session).unwrap().status = Status::Interrupted;
        assert!(!s.runs.last().unwrap().stopped(), "a crash gives the task back");

        // Stop pressed but the turn finished first: that is a success.
        let session = worker_run(&mut s, &id, &b, "finished anyway").await;
        s.request_stop(&session);
        s.active(&session).unwrap().status = Status::Succeeded;
        assert!(!s.runs.last().unwrap().stopped());

        // The server went down mid-run, once after a Stop and once with none.
        let session = worker_run(&mut s, &id, &b, "stopped, then the server died").await;
        s.request_stop(&session);
        let after = restarted(&s);
        assert!(after.runs.last().unwrap().stopped());
        s.active(&session).unwrap().status = Status::Interrupted;
        let session = worker_run(&mut s, &id, &b, "the server died").await;
        let after = restarted(&s);
        assert!(!after.runs.iter().find(|r| r.session_id.as_deref() == Some(session.as_str())).unwrap().stopped());

        assert!(!s.request_stop("a session no automation runs"));
        s.active(&session).unwrap().status = Status::Interrupted;
        let owed: Vec<_> = s.unsettled().into_iter().map(|u| u.stopped).collect();
        assert_eq!(owed, vec![true, false, false, true, false], "Board hears of the two asked-for stops alone");
    }

    #[tokio::test]
    async fn a_run_that_lost_its_claim_fails_and_owes_board_nothing_but_a_note() {
        let b = crate::board::scratch::open();
        let mut s = State::default();
        let id = s.save(None, worker_spec("t/w"), Utc::now()).unwrap();
        let session = worker_run(&mut s, &id, &b, "canceled while it ran").await;
        s.lose_lease(&session);
        // The interrupt that follows ends the turn; even a turn that finished first is no success.
        s.finish(&session, Status::Succeeded, Some("All fixed.".into()));
        let run = s.runs.last().unwrap();
        assert_eq!(run.status, Status::Failed);
        assert!(!run.stopped(), "losing the claim is not a Stop, so nothing is held");
        let owed = s.unsettled().pop().unwrap();
        assert!(owed.lease_lost && !owed.succeeded && !owed.stopped);
        // A loss seen only after the turn finished still keeps the run from publishing.
        let session = worker_run(&mut s, &id, &b, "finished, then found its claim gone").await;
        s.finish(&session, Status::Succeeded, Some("All fixed.".into()));
        s.lose_lease(&session);
        assert_eq!(s.runs.last().unwrap().status, Status::Failed);
        let owed = s.unsettled().pop().unwrap();
        assert!(owed.lease_lost && !owed.succeeded);
    }

    #[test]
    fn a_held_or_unsettled_run_outlives_the_history_limit() {
        let now = at("2026-11-30T00:00:00Z");
        let mut s = State::default();
        let id = s.save(None, spec(schedule(Frequency::Daily)), now).unwrap();
        let board = |held, settled| RunBoard {
            channel: "t/x".into(), message_id: "1".into(), thread: "1".into(), author: "ada".into(), link: "link".into(),
            task: true, settled, reply_id: None, note: None, lease: None, held, lease_lost: false,
        };
        let (_, session) = s.claim(&id, now, Trigger::Manual).unwrap().unwrap();
        let run = s.active(&session).unwrap();
        (run.status, run.board) = (Status::Interrupted, Some(board(true, true)));
        let held = run.id.clone();
        let (_, session) = s.claim(&id, now, Trigger::Manual).unwrap().unwrap();
        let run = s.active(&session).unwrap();
        (run.status, run.board) = (Status::Failed, Some(board(false, false)));
        let owing = run.id.clone();
        for _ in 0..KEPT_RUNS + 5 {
            let (_, session) = s.claim(&id, now, Trigger::Manual).unwrap().unwrap();
            s.active(&session).unwrap().status = Status::Succeeded;
        }
        s.claim(&id, now, Trigger::Manual).unwrap();
        assert!(s.runs.iter().any(|r| r.id == held), "the held run keeps its Retry");
        assert!(s.runs.iter().any(|r| r.id == owing), "the unsettled run still owes Board an answer");
        assert_eq!(s.runs.iter().filter(|r| !r.kept()).count(), KEPT_RUNS);
    }

    /// A trigger save queued on the store while its channel is archived and the archive's
    /// pass reads the store and finds nothing to pause: the save must refuse when it
    /// gets the lock, or the archived channel keeps an automation nothing will pause.
    #[tokio::test]
    async fn a_trigger_save_queued_behind_an_archive_is_refused_under_the_store_lock() {
        let b = crate::board::scratch::open();
        b.say("dev", "hi");
        let engine = b.engine.clone();
        let refuse: &'static (dyn Fn(&str) -> Result<()> + Send + Sync) =
            Box::leak(Box::new(move |c: &str| crate::board::archive::refuse_archived_in(Some(&engine), c)));
        let root = std::env::temp_dir().join(Uuid::now_v7().to_string());
        std::fs::create_dir(&root).unwrap();
        let service: &'static Service = Box::leak(Box::new(Service {
            path: root.join("automations.json"),
            state: Mutex::new(State::default()),
            completions: mpsc::unbounded_channel().0,
            sink: Sink::new(|_, _| {}),
        }));

        let held = service.state.lock().await;
        let save = tokio::spawn(save_in(service, refuse, None, board_spec("dev")));
        for _ in 0..5 {
            tokio::task::yield_now().await;
        }
        b.engine.archive_channel(&b.user(), "dev").unwrap();
        assert!(held.automations.is_empty(), "the pass finds nothing to pause");
        drop(held);
        assert!(save.await.unwrap().unwrap_err().to_string().contains("archived on Board"));
        assert!(service.state.lock().await.automations.is_empty(), "nothing slipped in behind it");

        b.engine.restore_channel(&b.user(), "dev").unwrap();
        save_in(service, refuse, None, board_spec("dev")).await.unwrap();
    }

    fn board_spec(channel: &str) -> Spec {
        let mut spec = spec(schedule(Frequency::Daily));
        spec.board = Some(BoardTrigger { channel: channel.into(), reply: true, ..BoardTrigger::default() });
        spec
    }

    async fn next_event(follow: &mut crate::board::backend::Follow) -> Event {
        tokio::time::timeout(Duration::from_secs(20), follow.events.recv())
            .await
            .expect("an event in time")
            .expect("the tail still open")
            .expect("an event Carbon reads")
    }

    /// Every message that started a run or waits in the queue, in order.
    fn taken(s: &State) -> Vec<String> {
        let ran = s.runs.iter().filter(|r| r.status != Status::Skipped).filter_map(|r| r.board.as_ref()).map(|b| b.message_id.clone());
        let queued = s.automations[0].board.iter().flat_map(|b| &b.queue).map(|q| q.message.id.clone());
        ran.chain(queued).collect()
    }

    #[tokio::test]
    async fn a_board_trigger_resumes_after_a_restart_with_no_repeat_and_no_miss() {
        use crate::board::{backend::{Board, Filters}, scratch};
        let b = scratch::open();
        let me = b.board.principal();
        let path = b.dir.join("automations.json");
        let all = Filters::default();
        b.say("t/x", "before the trigger existed");

        let now = Utc::now();
        let mut s = State::default();
        let id = s.save(None, board_spec("t/x"), now).unwrap();
        // A new trigger starts at the head, as the listener's first follow does.
        let head = b.board.head().await.unwrap();
        s.automation(&id).unwrap().board.get_or_insert_default().cursor = Some(head.clone());
        persist(&path, &s).unwrap();

        let mut follow = b.board.follow("t/x", &all, &head).await.unwrap();
        let one = b.say("t/x", "one");
        let two = b.say("t/x", "two");
        for _ in 0..2 {
            let event = next_event(&mut follow).await;
            s.deliver(&id, &event, &me, "link", now).unwrap();
            persist(&path, &s).unwrap();
        }
        drop(follow);
        let three = b.say("t/x", "three, while the server was down");

        let mut s: State = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        let cursor = s.automations[0].board.as_ref().unwrap().cursor.clone().unwrap();
        let mut follow = b.board.follow("t/x", &all, &cursor).await.unwrap();
        let event = next_event(&mut follow).await;
        assert_eq!(event.message.as_ref().unwrap().id, three, "the saved cursor resumes after the last event handled");
        assert_eq!(s.deliver(&id, &event, &me, "link", now).unwrap().0, Delivery::Queued);
        let four = b.say("t/x", "four");
        let event = next_event(&mut follow).await;
        s.deliver(&id, &event, &me, "link", now).unwrap();
        persist(&path, &s).unwrap();
        drop(follow);

        // A crash between the board's answer and the write replays events: none runs twice.
        let mut replay = b.board.follow("t/x", &all, &head).await.unwrap();
        for _ in 0..4 {
            let event = next_event(&mut replay).await;
            assert_eq!(s.deliver(&id, &event, &me, "link", now).unwrap().0, Delivery::Ignored);
        }
        assert_eq!(taken(&s), vec![one, two, three, four]);

        // Carbon's own reply in the thread starts nothing.
        let mut follow = b.board.follow("t/x", &all, &b.board.head().await.unwrap()).await.unwrap();
        b.board.reply(&taken(&s)[0], "done", "carbon-run-x").await.unwrap();
        let event = next_event(&mut follow).await;
        assert_eq!(s.deliver(&id, &event, &me, "link", now).unwrap().0, Delivery::Ignored);
    }

    #[tokio::test]
    async fn a_busy_board_trigger_queues_five_then_counts_overflow_and_drains_in_order() {
        use crate::board::{backend::{Board, Filters}, scratch};
        let b = scratch::open();
        let me = b.board.principal();
        let now = Utc::now();
        let mut s = State::default();
        let id = s.save(None, board_spec("t/q"), now).unwrap();
        let head = b.board.head().await.unwrap();
        let mut follow = b.board.follow("t/q", &Filters::default(), &head).await.unwrap();
        let mut posted = vec![];
        for n in 0..7 {
            posted.push(b.say("t/q", &format!("message {n}")));
        }
        let mut deliveries = vec![];
        for _ in 0..7 {
            let event = next_event(&mut follow).await;
            deliveries.push(s.deliver(&id, &event, &me, "link", now).unwrap().0);
        }
        use Delivery::*;
        assert_eq!(deliveries, vec![Launch, Queued, Queued, Queued, Queued, Queued, Overflow]);
        let state = s.automations[0].board.as_ref().unwrap();
        assert_eq!((state.queue.len(), state.overflow), (QUEUE_CAP, 1));
        let dropped = s.runs.iter().find(|r| r.status == Status::Skipped).unwrap();
        assert_eq!(dropped.board.as_ref().unwrap().message_id, posted[6]);
        assert!(dropped.detail.as_deref().unwrap().contains("queue was full"));

        assert!(s.next_queued(&id, now).unwrap().is_none(), "nothing starts while the run is busy");
        s.runs.iter_mut().find(|r| r.status == Status::Running).unwrap().status = Status::Succeeded;
        let (spec, _) = s.next_queued(&id, now).unwrap().expect("the oldest waiting message");
        assert!(spec.prompt.contains("message 1") && spec.prompt.contains("<board_message"));
        assert_eq!(s.automations[0].board.as_ref().unwrap().queue.len(), QUEUE_CAP - 1);
    }
}
