//! An Atom's asks on its private Board channel (#367). Every card an Atom, or a
//! task it started, holds open — a permission, a plan, a question, a secret —
//! is also posted in the Atom's own channel, where the user can answer it. One
//! answer resolves both copies, and the channel's copy is edited to say what
//! became of it. See docs/atoms.md.
//!
//! The card is posted only where nobody but the user reads, and only the user,
//! as Board verifies them, can answer it there. A secret is never answered by
//! a message: the channel's card opens Carbon's own secret card, and Carbon
//! writes nothing of the value to Board.
use super::{
    board::{by_user, channel_on, profile, Me},
    Subject,
};
use crate::board::{
    backend::{Board, Message, PROFILE},
    engine::{length, BoardError, ASK_LABEL, DECLINES, TEXT_MAX},
};
use anyhow::{bail, Result};
use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    path::PathBuf,
    sync::{LazyLock, Mutex, OnceLock},
};
use tokio::sync::mpsc;

/// What a card asks for.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Kind {
    Permission,
    Plan,
    Question,
    Secret,
}

impl Kind {
    fn label(self) -> &'static str {
        match self {
            Kind::Permission => "permission",
            Kind::Plan => "plan",
            Kind::Question => "question",
            Kind::Secret => "secret",
        }
    }
}

/// Where a card's answer came from, said under its outcome.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Place {
    Board,
    Carbon,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", tag = "state")]
enum State {
    Open,
    /// A Board answer is with the session. Whatever settles the ask meanwhile
    /// is held in `decided` until it comes back, since only then is it known
    /// whose answer the session took: the decision of whichever side won is
    /// queued before the losing side hears "no pending request".
    Answering {
        #[serde(default)]
        given: Option<String>,
        #[serde(default)]
        decided: Option<String>,
        /// The turn ended meanwhile, so a failed answer closes the card rather
        /// than reopening one nothing could answer.
        #[serde(default)]
        stranded: bool,
    },
    /// The session took the Board answer; its own decision is still to come.
    Taken {
        #[serde(default)]
        given: Option<String>,
    },
    /// Settled for good. `published` once Board has the edit saying so; until
    /// then it stays on disk and is retried, across restarts too.
    Done {
        outcome: String,
        #[serde(default)]
        published: bool,
    },
}

impl State {
    fn done(&self) -> bool {
        matches!(self, State::Done { .. })
    }
}

/// One ask posted on Board.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Card {
    /// The root message on Board.
    message: String,
    /// The Atom's profile, which posted the card and is the only one that may edit it.
    profile: String,
    #[serde(default)]
    channel: String,
    session: String,
    /// The ask's request id, or the secret request's id.
    request: String,
    kind: Kind,
    /// The task's title, or `None` for the Atom's own chat.
    #[serde(default)]
    task: Option<String>,
    /// The text as first posted; the outcome goes under it.
    text: String,
    /// The ask's own event payload, or a secret request's metadata. Never a value.
    ask: Value,
    state: State,
}

static CARDS: LazyLock<Mutex<Vec<Card>>> = LazyLock::new(Mutex::default);
static SAVED: OnceLock<PathBuf> = OnceLock::new();
static QUEUE: OnceLock<mpsc::UnboundedSender<(String, Value)>> = OnceLock::new();

fn cards() -> std::sync::MutexGuard<'static, Vec<Card>> {
    CARDS.lock().unwrap_or_else(|e| e.into_inner())
}

/// Keeps every card Board doesn't yet show as settled on disk: an open one, so
/// a restart can say on Board it is gone, and a settled one whose edit hasn't
/// landed, so it is retried.
fn save(cards: &[Card]) {
    let Some(path) = SAVED.get() else { return };
    let open: Vec<&Card> = cards.iter().filter(|c| !matches!(c.state, State::Done { published: true, .. })).collect();
    if let Ok(bytes) = serde_json::to_vec(&open) {
        let _ = crate::store::write_private_atomic(path, &bytes);
    }
}

/// Hands every event that opens or closes an ask to the worker. Called from
/// `Sink::emit` for every event, so it filters before it copies anything.
pub(crate) fn observe(event: &str, value: &Value) {
    let Some(queue) = QUEUE.get() else { return };
    let wanted = match event {
        "agent_event" => matches!(
            value["payload"]["type"].as_str(),
            Some("permission_requested" | "questions_asked" | "permission_decided" | "background_tasks_changed")
        ),
        "session_status" | "secret_requests_changed" | ANSWERED => true,
        _ => false,
    };
    if wanted {
        let _ = queue.send((event.to_owned(), value.clone()));
    }
}

/// The worker's own event: what became of a Board answer, queued behind the
/// decision events the session emitted while taking or refusing it.
const ANSWERED: &str = "atom_ask_answered";

/// The cards a previous server left, settled: no child survives a restart, so
/// an open one is gone, and a settled one keeps waiting for its edit.
fn leftovers(path: &std::path::Path) -> Vec<Card> {
    let left: Vec<Card> = std::fs::read(path).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
    left.into_iter()
        .map(|mut card| {
            if !card.state.done() {
                card.state = State::Done { outcome: "No longer waiting: Carbon restarted".into(), published: false };
            }
            card
        })
        .collect()
}

/// Starts the worker that posts and closes cards, after loading what the
/// previous server left for Board to be told.
pub(super) fn start(home: PathBuf) {
    let path = home.join("atoms-board-asks.json");
    {
        let mut cards = cards();
        cards.extend(leftovers(&path));
        let _ = SAVED.set(path);
        save(&cards);
    }
    let (tx, mut rx) = mpsc::unbounded_channel::<(String, Value)>();
    if QUEUE.set(tx).is_err() {
        return;
    }
    tokio::spawn(async move {
        let mut live = Liveness::default();
        let mut tick = tokio::time::interval(std::time::Duration::from_secs(5));
        loop {
            let next = tokio::select! {
                next = rx.recv() => next,
                _ = tick.tick() => {
                    if let Some(board) = super::board::backend() {
                        publish_all(board.as_ref()).await;
                    }
                    continue;
                }
            };
            let Some((event, value)) = next else { return };
            let Some(board) = super::board::backend() else { continue };
            if event == ANSWERED {
                finish(board.as_ref(), str_of(&value, "message"), Outcome::of(&value)).await;
                continue;
            }
            let Ok(service) = super::service() else { continue };
            let subjects = super::subjects(service).await;
            let ctx = Ctx { board: board.as_ref(), subjects: &subjects, on: super::board::ON };
            let origin = match value["sessionId"].as_str() {
                Some(session) if opens(&event, &value) => origin(session).await,
                _ => None,
            };
            if let Err(e) = note(&ctx, &mut live, &event, &value, origin).await {
                eprintln!("[atom asks] {e:#}");
            }
        }
    });
}

fn opens(event: &str, value: &Value) -> bool {
    event == "secret_requests_changed"
        || matches!(value["payload"]["type"].as_str(), Some("permission_requested" | "questions_asked"))
}

/// Where an ask came from: the session's parent, and its title.
#[derive(Clone, Debug, Default)]
struct Origin {
    parent: Option<String>,
    title: String,
    archived: bool,
}

async fn origin(session: &str) -> Option<Origin> {
    let item = crate::store::get_session_index_item(session).await.ok()??;
    Some(Origin { parent: item.parent_session_id, title: item.title, archived: item.archived })
}

/// What the worker needs to know of the world, so the rules are tested on a scratch board.
struct Ctx<'a> {
    board: &'a dyn Board,
    subjects: &'a [Subject],
    on: &'a str,
}

/// Sessions with a turn running or a background task, which keep an ask answerable.
#[derive(Default)]
struct Liveness {
    running: HashSet<String>,
    tasks: HashSet<String>,
}

/// The Atom whose channel shows `session`'s asks: the Atom's own chat, or a
/// session it started itself. A session a task started stays with the task (#273).
fn asker<'a>(ctx: &Ctx<'a>, session: &str, origin: Option<&Origin>) -> Option<(&'a Subject, Option<String>)> {
    let subjects: &'a [Subject] = ctx.subjects;
    let atom = subjects.iter().filter(|s| s.board.enabled && channel_on(s, ctx.on).is_some()).find(|s| {
        s.session_id == session || origin.is_some_and(|o| !o.archived && o.parent.as_deref() == Some(s.session_id.as_str()))
    })?;
    let task = (atom.session_id != session).then(|| origin.map(|o| o.title.clone()).filter(|t| !t.trim().is_empty()).unwrap_or_else(|| "Untitled task".into()));
    Some((atom, task))
}

async fn note(ctx: &Ctx<'_>, live: &mut Liveness, event: &str, value: &Value, origin: Option<Origin>) -> Result<()> {
    let session = value["sessionId"].as_str().unwrap_or_default();
    let payload = &value["payload"];
    match (event, payload["type"].as_str()) {
        ("agent_event", Some("permission_requested")) => {
            let plan = matches!(payload["toolName"].as_str(), Some("ExitPlanMode" | "exit_plan_mode"));
            let kind = if plan { Kind::Plan } else { Kind::Permission };
            open(ctx, session, origin.as_ref(), kind, str_of(payload, "requestId"), payload.clone()).await?;
        }
        ("agent_event", Some("questions_asked")) => {
            open(ctx, session, origin.as_ref(), Kind::Question, str_of(payload, "requestId"), payload.clone()).await?;
        }
        ("agent_event", Some("permission_decided")) => {
            let outcome = decided_outcome(payload);
            settle(ctx.board, session, str_of(payload, "requestId"), outcome).await?;
        }
        ("agent_event", Some("background_tasks_changed")) => {
            if payload["tasks"].as_array().is_some_and(|t| !t.is_empty()) {
                live.tasks.insert(session.to_owned());
            } else {
                live.tasks.remove(session);
                strand(ctx.board, live, session).await?;
            }
        }
        ("session_status", _) => {
            if value["status"] == "in_progress" {
                live.running.insert(session.to_owned());
            } else {
                live.running.remove(session);
                strand(ctx.board, live, session).await?;
            }
        }
        ("secret_requests_changed", _) => {
            for request in value["requests"].as_array().into_iter().flatten() {
                let id = str_of(request, "id");
                match request["state"].as_str() {
                    Some("pending") => open(ctx, session, origin.as_ref(), Kind::Secret, id, secret_view(request)).await?,
                    Some(state) => settle(ctx.board, session, id, secret_outcome(state)).await?,
                    None => {}
                }
            }
            let listed: HashSet<&str> = value["requests"].as_array().into_iter().flatten().filter_map(|r| r["id"].as_str()).collect();
            let gone: Vec<String> = cards()
                .iter()
                .filter(|c| c.kind == Kind::Secret && c.session == session && !listed.contains(c.request.as_str()))
                .map(|c| c.request.clone())
                .collect();
            for id in gone {
                settle(ctx.board, session, &id, "No longer waiting".into()).await?;
            }
        }
        _ => {}
    }
    Ok(())
}

/// Whether Board refused a write with `code`.
fn refused(error: &anyhow::Error, code: &str) -> bool {
    error.downcast_ref::<BoardError>().is_some_and(|e| e.code == code)
}

fn str_of<'v>(value: &'v Value, key: &str) -> &'v str {
    value[key].as_str().unwrap_or_default()
}

/// A secret request as the channel may show it: what it is for, never a value.
fn secret_view(request: &Value) -> Value {
    json!({
        "id": request["id"],
        "purpose": request["purpose"],
        "fields": request["fields"],
        "target": request["target"],
        "expiresAt": request["expiresAt"],
    })
}

fn secret_outcome(state: &str) -> String {
    match state {
        "running" | "used" => "Provided",
        "failed" => "Provided, but it failed. Ask for a new one to retry",
        "denied" => "Denied",
        "cancelled" => "Withdrawn by the agent",
        "expired" => "Expired",
        _ => "No longer waiting",
    }
    .into()
}

fn decided_outcome(payload: &Value) -> String {
    if payload["automatic"] == true {
        return "No longer waiting".into();
    }
    let label = str_of(payload, "label");
    match (payload["behavior"].as_str(), label) {
        (Some("deny"), _) => "Denied".into(),
        // A question's decision is labelled by the session itself, not by an option.
        (_, "" | "Answered") => "Answered".into(),
        (_, "Skipped") => "Skipped".into(),
        (_, label) => format!("Answered: {label}"),
    }
}

/// Posts a card for an ask, when its session belongs to an Atom whose channel
/// only the user reads. Anything else posts nothing: a shared channel never
/// carries an ask, whatever the user allowed the Atom to post there.
async fn open(ctx: &Ctx<'_>, session: &str, origin: Option<&Origin>, kind: Kind, request: &str, ask: Value) -> Result<()> {
    if request.is_empty() || cards().iter().any(|c| c.session == session && c.request == request) {
        return Ok(());
    }
    let Some((atom, task)) = asker(ctx, session, origin) else { return Ok(()) };
    let Some(channel) = channel_on(atom, ctx.on) else { return Ok(()) };
    let profile = profile(atom, Some(ctx.on));
    let text = card_text(kind, task.as_deref(), &ask);
    let labels = BTreeMap::from([(ASK_LABEL.to_owned(), kind.label().to_owned())]);
    // Board refuses the card in the same write when anyone else reads the channel.
    let posted = match ctx.board.as_profile(&profile).post(channel, &text, &labels, &format!("carbon-ask-{session}-{request}")).await {
        Ok(posted) => posted,
        Err(e) if refused(&e, "channel_not_private") => return Ok(()),
        Err(e) => return Err(e),
    };
    let mut cards = cards();
    if cards.iter().any(|c| c.message == posted.id) {
        return Ok(());
    }
    let card = Card { message: posted.id, profile, channel: channel.to_owned(), session: session.into(), request: request.into(), kind, task, text, ask, state: State::Open };
    cards.push(card);
    save(&cards);
    Ok(())
}

/// The outcome as Board shows it: the answer, and where it was given. A
/// question answered on Board names its answers; a secret provided says
/// nothing of where, since both cards hand the value to the same hand-off.
fn shown(kind: Kind, outcome: &str, given: Option<&str>, place: Place) -> String {
    let outcome = match (given, outcome) {
        (Some(given), "Answered") => format!("Answered: {}", clip(given, ANSWER_SHOWN)),
        _ => outcome.to_owned(),
    };
    match (place, kind) {
        _ if outcome.starts_with("No longer waiting") => outcome,
        (Place::Board, _) => format!("{outcome}, on Board"),
        (Place::Carbon, Kind::Secret) => outcome,
        (Place::Carbon, _) => format!("{outcome}, in Carbon"),
    }
}

/// The session settled the ask for `request`: its decision, a secret's new
/// state, or the turn ending. A card with a Board answer in flight holds it
/// until that answer comes back; a settled card never changes again.
async fn settle(board: &dyn Board, session: &str, request: &str, outcome: String) -> Result<()> {
    let message = {
        let mut cards = cards();
        let Some(card) = cards.iter_mut().find(|c| c.session == session && c.request == request) else { return Ok(()) };
        card.state = match card.state.clone() {
            State::Open => State::Done { outcome: shown(card.kind, &outcome, None, Place::Carbon), published: false },
            State::Answering { given, decided: None, stranded } => State::Answering { given, decided: Some(outcome), stranded },
            State::Taken { given } => State::Done { outcome: shown(card.kind, &outcome, given.as_deref(), Place::Board), published: false },
            State::Answering { .. } | State::Done { .. } => return Ok(()),
        };
        let message = card.message.clone();
        save(&cards);
        message
    };
    publish(board, &message).await;
    Ok(())
}

/// What became of a Board answer once the session was told.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Outcome {
    /// The session took it.
    Sent,
    /// The ask had closed: answered in Carbon, or its child gone.
    Closed,
    /// Something else went wrong; the ask may still be open.
    Failed,
}

impl Outcome {
    fn of(value: &Value) -> Outcome {
        match value["outcome"].as_str() {
            Some("sent") => Outcome::Sent,
            Some("closed") => Outcome::Closed,
            _ => Outcome::Failed,
        }
    }

    fn name(self) -> &'static str {
        match self {
            Outcome::Sent => "sent",
            Outcome::Closed => "closed",
            Outcome::Failed => "failed",
        }
    }
}

/// Settles a card once its Board answer comes back, in the worker's order, so
/// whatever the session decided meanwhile has already been held. The side
/// whose answer the session took is the one the card names; a failure with
/// nothing decided gives the card back for another try.
async fn finish(board: &dyn Board, message: &str, outcome: Outcome) {
    let changed = {
        let mut cards = cards();
        let Some(card) = cards.iter_mut().find(|c| c.message == message) else { return };
        let State::Answering { given, decided, stranded } = card.state.clone() else { return };
        card.state = match (outcome, decided) {
            (Outcome::Sent, Some(d)) => State::Done { outcome: shown(card.kind, &d, given.as_deref(), Place::Board), published: false },
            (Outcome::Sent, None) => State::Taken { given },
            (_, Some(d)) => State::Done { outcome: shown(card.kind, &d, None, Place::Carbon), published: false },
            (Outcome::Closed, None) => State::Done { outcome: "No longer waiting".into(), published: false },
            (Outcome::Failed, None) if stranded => State::Done { outcome: "No longer waiting".into(), published: false },
            (Outcome::Failed, None) => State::Open,
        };
        let reopened = card.state == State::Open;
        save(&cards);
        reopened
    };
    if changed {
        touched(message);
    }
    publish(board, message).await;
}

/// A card's state moved with no Board write to say so; the channel's view reads it again.
fn touched(message: &str) {
    let channel = cards().iter().find(|c| c.message == message).map(|c| c.channel.clone());
    if let (Some(channel), Ok(sink)) = (channel, sink()) {
        let _ = sink.emit(crate::board::CHANGED, json!({ "channels": [channel] }));
    }
}

/// A turn that ended with nothing left to answer an ask takes it away, the
/// rule the app's own cards follow (`Live::strand`). A question that can be
/// answered by a later message stays.
async fn strand(board: &dyn Board, live: &Liveness, session: &str) -> Result<()> {
    if live.running.contains(session) || live.tasks.contains(session) {
        return Ok(());
    }
    let strandable = |c: &Card| c.session == session && c.kind != Kind::Secret && c.ask["replyAsMessage"] != true;
    let stranded: Vec<String> = {
        let mut cards = cards();
        // A card with an answer in flight keeps it, and learns the turn is gone for when it comes back.
        let mut marked = false;
        for card in cards.iter_mut().filter(|c| strandable(c)) {
            if let State::Answering { stranded, .. } = &mut card.state {
                marked |= !*stranded;
                *stranded = true;
            }
        }
        if marked {
            save(&cards);
        }
        cards.iter().filter(|c| strandable(c) && c.state == State::Open).map(|c| c.request.clone()).collect()
    };
    for request in stranded {
        settle(board, session, &request, "No longer waiting".into()).await?;
    }
    Ok(())
}

/// Edits a settled card on Board, once. A failed edit leaves it unpublished on
/// disk for the worker's next tick, or the next server, to try again.
async fn publish(board: &dyn Board, message: &str) {
    let Some(card) = cards().iter().find(|c| c.message == message).cloned() else { return };
    let State::Done { outcome, published: false } = &card.state else { return };
    let text = settled_text(&card.text, outcome);
    match board.as_profile(&card.profile).edit(&card.message, &text).await {
        Ok(()) => {
            let mut cards = cards();
            if let Some(c) = cards.iter_mut().find(|c| c.message == message) {
                c.state = State::Done { outcome: outcome.clone(), published: true };
            }
            save(&cards);
        }
        Err(e) => eprintln!("[atom asks] couldn't mark card {message} settled: {e:#}"),
    }
}

/// The most of an answer a card's outcome repeats; a long free-text answer is
/// the reply's to keep, not the card's.
const ANSWER_SHOWN: usize = 240;
/// The most of an outcome a card shows, whatever it says.
const OUTCOME_SHOWN: usize = 300;

/// The card's text with its outcome under it, within Board's limit, so the
/// edit can always land: a refused one would be retried forever. The outcome
/// is clipped first, then the card's own text gives way.
fn settled_text(text: &str, outcome: &str) -> String {
    let line = format!("\n\n---\n**{}.**", clip(outcome, OUTCOME_SHOWN));
    let room = TEXT_MAX.saturating_sub(length(&line));
    format!("{}{line}", clip(text, room))
}

/// `text` cut to `max` UTF-16 units, Board's measure, with an ellipsis where it was cut.
fn clip(text: &str, max: usize) -> String {
    if length(text) <= max {
        return text.to_owned();
    }
    let mut out = String::new();
    for c in text.chars() {
        if length(&out) + c.len_utf16() + 1 > max {
            break;
        }
        out.push(c);
    }
    out.push('…');
    out
}

/// Retries every settled card Board doesn't show yet.
async fn publish_all(board: &dyn Board) {
    let waiting: Vec<String> = cards().iter().filter(|c| matches!(c.state, State::Done { published: false, .. })).map(|c| c.message.clone()).collect();
    for message in waiting {
        publish(board, &message).await;
    }
}

const PLAN_SHOWN: usize = 6000;
const ARGUMENT_SHOWN: usize = 1500;

fn cut(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_owned();
    }
    format!("{}…", text.chars().take(max).collect::<String>())
}

/// A fence long enough that nothing inside `text` closes it.
fn fenced(text: &str) -> String {
    let run = text.split(|c| c != '`').map(str::len).max().unwrap_or(0).max(2) + 1;
    let fence = "`".repeat(run);
    format!("{fence}\n{text}\n{fence}")
}

/// What a held call would act on, in a line the reader can judge it by.
fn argument(input: &Value) -> Option<String> {
    ["command", "file_path", "path", "url", "pattern", "query"]
        .iter()
        .find_map(|key| input[*key].as_str().filter(|s| !s.trim().is_empty()))
        .map(|s| cut(s, ARGUMENT_SHOWN))
}

fn options(ask: &Value) -> Vec<&Value> {
    ask["options"].as_array().map(|o| o.iter().collect()).unwrap_or_default()
}

/// The card's text as Board shows it, to anyone reading the channel without Carbon.
fn card_text(kind: Kind, task: Option<&str>, ask: &Value) -> String {
    let from = match task {
        Some(title) => format!("From the task “{title}”"),
        None => "In my chat".to_owned(),
    };
    let numbered = |ask: &Value| options(ask).iter().enumerate().map(|(i, o)| format!("{}. {}", i + 1, str_of(o, "label"))).collect::<Vec<_>>().join("\n");
    match kind {
        Kind::Permission => {
            let what = ["description", "title", "displayName", "toolName"].iter().find_map(|k| ask[*k].as_str().filter(|s| !s.is_empty())).unwrap_or("A tool call");
            let mut text = format!("I need your OK · {from}\n\n{what}");
            if let Some(arg) = argument(&ask["input"]) {
                text.push_str(&format!("\n\n{}", fenced(&arg)));
            }
            text.push_str(&format!("\n\n{}\n\nReply **allow**, **deny**, or an option's number.", numbered(ask)));
            text
        }
        Kind::Plan => {
            let plan = cut(ask["input"]["plan"].as_str().unwrap_or_default().trim(), PLAN_SHOWN);
            format!("Plan to approve · {from}\n\n{plan}\n\n{}\n\nReply **approve**, **deny**, or an option's number.", numbered(ask))
        }
        Kind::Question => {
            let questions = ask["questions"].as_array().cloned().unwrap_or_default();
            let mut text = format!("I have a question · {from}");
            for (i, q) in questions.iter().enumerate() {
                let head = q["header"].as_str().map(|h| format!("**{h}** · ")).unwrap_or_default();
                let number = if questions.len() > 1 { format!("{}. ", i + 1) } else { String::new() };
                text.push_str(&format!("\n\n{number}{head}{}", str_of(q, "question")));
                for o in q["options"].as_array().into_iter().flatten() {
                    let detail = o["description"].as_str().map(|d| format!(" — {d}")).unwrap_or_default();
                    text.push_str(&format!("\n- {}{detail}", str_of(o, "label")));
                }
                if q["multiSelect"] == true {
                    text.push_str("\n_Pick any, separated by commas._");
                }
            }
            text.push_str(if questions.len() > 1 { "\n\nReply with one line per question, like `1. your answer`." } else { "\n\nReply with your answer." });
            text
        }
        Kind::Secret => {
            let fields = ask["fields"].as_array().into_iter().flatten().map(|f| str_of(f, "label")).collect::<Vec<_>>().join(", ");
            let target = &ask["target"];
            let to = match target["kind"].as_str() {
                Some("command") => format!("It goes to a command:\n\n{}", fenced(&cut(&json_words(&target["command"]), ARGUMENT_SHOWN))),
                Some("file") => format!("It goes into the file `{}`.", str_of(target, "path")),
                Some("browser") => format!("It goes into a form on {}.", str_of(target, "origin")),
                Some("figma_credential") => "It is saved as your Figma token.".into(),
                _ => String::new(),
            };
            format!(
                "I need a secret · {from}\n\n{}\n\nFields: {fields}\n\n{to}\n\nProvide it in Carbon, on this card. Never paste a secret here: Carbon won't use it. Reply **deny** to refuse.",
                str_of(ask, "purpose")
            )
        }
    }
}

fn json_words(command: &Value) -> String {
    let quoted = |word: &str| {
        let plain = !word.is_empty() && word.chars().all(|c| c.is_ascii_alphanumeric() || "-_./=:,@%+".contains(c));
        if plain { word.to_owned() } else { format!("'{}'", word.replace('\'', r"'\''")) }
    };
    command.as_array().into_iter().flatten().filter_map(Value::as_str).map(quoted).collect::<Vec<_>>().join(" ")
}

/// An answer to a card.
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Answer {
    /// One of a permission's or a plan's options, by id.
    Option(String),
    /// A question card's answers, keyed by each question's text.
    Questions(HashMap<String, String>),
    /// Refuse a secret request.
    DenySecret,
}

/// What became of an answer.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", tag = "outcome")]
pub(crate) enum Answered {
    Sent,
    /// Settled before, here or in Carbon.
    Already { how: String },
    /// Another answer is with the session now. Nothing was sent; if that one
    /// fails, the card opens again and this one can be retried.
    Pending,
    /// The ask closed before the answer reached it.
    Closed,
}

/// Where an answer is delivered. The real one is the session manager; tests record.
#[async_trait]
pub(crate) trait Resolve: Send + Sync {
    /// Whether telling the session emits its decision into the worker's queue,
    /// so the answer's own result must be queued behind it to keep the order.
    fn queued(&self) -> bool {
        false
    }
    async fn permission(&self, session: &str, request: &str, option: &str) -> Result<()>;
    async fn questions(&self, session: &str, request: &str, answers: HashMap<String, String>) -> Result<()>;
    async fn deny_secret(&self, session: &str, id: &str) -> Result<()>;
}

/// The answer reaches the session the way the app's own card sends it.
pub(crate) struct Sessions;

#[async_trait]
impl Resolve for Sessions {
    fn queued(&self) -> bool {
        QUEUE.get().is_some()
    }
    async fn permission(&self, session: &str, request: &str, option: &str) -> Result<()> {
        crate::session::manager().respond_permission(session, request, option, &sink()?).await
    }
    async fn questions(&self, session: &str, request: &str, answers: HashMap<String, String>) -> Result<()> {
        crate::session::manager().answer_questions(session, request, answers, &sink()?).await
    }
    async fn deny_secret(&self, session: &str, id: &str) -> Result<()> {
        crate::secrets::deny(session, id, &sink()?).map_err(anyhow::Error::msg)
    }
}

fn sink() -> Result<crate::sink::Sink> {
    Ok(super::service()?.sink.clone())
}

/// Every error a session gives once its ask has closed: answered elsewhere, or
/// its child gone. The frontend's `CLOSED` in askClaims.ts lists the same.
fn closed(error: &anyhow::Error) -> bool {
    let text = format!("{error:#}");
    [
        "no running session ",
        "no pending permission request ",
        "no pending Codex question ",
        "This question was dismissed.",
        "session no longer exists",
        "that pi session is no longer running",
        "pi's stdin is closed",
        "pi's stdin writer has stopped",
        "the agent connection is closed",
        "the agent's input pipe is closed",
        "Broken pipe (os error 32)",
        "This hand-off is unavailable.",
        "This hand-off has already been answered.",
    ]
    .iter()
    .any(|p| text.starts_with(p))
}

/// Answers the card posted as `message`, once, whichever side answers first.
/// The claim is taken before the session is told, so a second answer — a
/// reply racing a click — sends nothing. What the session made of it settles
/// the card in the worker, behind any decision the session emitted meanwhile.
pub(crate) async fn answer(board: &dyn Board, message: &str, answer: Answer, resolve: &dyn Resolve) -> Result<Answered> {
    let card = match claim(message, &answer)? {
        Ok(card) => card,
        Err(answered) => return Ok(answered),
    };
    touched(message);
    let sent = match answer {
        Answer::Option(id) => resolve.permission(&card.session, &card.request, &id).await,
        Answer::Questions(answers) => resolve.questions(&card.session, &card.request, answers).await,
        Answer::DenySecret => resolve.deny_secret(&card.session, &card.request).await,
    };
    let outcome = match &sent {
        Ok(()) => Outcome::Sent,
        Err(e) if closed(e) => Outcome::Closed,
        Err(_) => Outcome::Failed,
    };
    match QUEUE.get().filter(|_| resolve.queued()) {
        Some(queue) => {
            let _ = queue.send((ANSWERED.to_owned(), json!({ "message": message, "outcome": outcome.name() })));
        }
        None => finish(board, message, outcome).await,
    }
    match outcome {
        Outcome::Sent => Ok(Answered::Sent),
        Outcome::Closed => Ok(Answered::Closed),
        Outcome::Failed => Err(sent.unwrap_err()),
    }
}

/// Takes the card for `answer`, or says why it can't be taken.
fn claim(message: &str, answer: &Answer) -> Result<std::result::Result<Card, Answered>> {
    let mut cards = cards();
    let Some(card) = cards.iter_mut().find(|c| c.message == message) else { bail!("This card is no longer open.") };
    match &card.state {
        State::Done { outcome, .. } => return Ok(Err(Answered::Already { how: outcome.clone() })),
        State::Answering { .. } => return Ok(Err(Answered::Pending)),
        State::Taken { .. } => return Ok(Err(Answered::Already { how: "answered on Board".into() })),
        State::Open => {}
    }
    match (answer, card.kind) {
        (Answer::Option(id), Kind::Permission | Kind::Plan) if options(&card.ask).iter().any(|o| o["id"] == id.as_str()) => {}
        (Answer::Questions(_), Kind::Question) | (Answer::DenySecret, Kind::Secret) => {}
        _ => bail!("That answer doesn't fit this card."),
    }
    let given = match answer {
        Answer::Questions(answers) => {
            let asked = card.ask["questions"].as_array().cloned().unwrap_or_default();
            let given: Vec<&str> = asked.iter().filter_map(|q| answers.get(str_of(q, "question")).map(String::as_str)).collect();
            (!given.is_empty()).then(|| given.join(" · "))
        }
        _ => None,
    };
    card.state = State::Answering { given, decided: None, stranded: false };
    let taken = card.clone();
    save(&cards);
    Ok(Ok(taken))
}

/// Whether `root` starts an ask card's thread, whose replies are answers and
/// never an Atom's prompt. Read off the label Board keeps on the root, so a
/// card the registry has forgotten, closed by a restart or long settled, still counts.
pub(super) async fn is_ask_thread(board: &dyn Board, root: &str) -> bool {
    if cards().iter().any(|c| c.message == root) {
        return true;
    }
    board.thread(root).await.is_ok_and(|t| t.message.labels.contains_key(ASK_LABEL))
}

/// Takes a reply in a card's thread as an answer. Only the user, as Board
/// verified them, answers: anyone else's reply is refused with a note, and the
/// card's own Atom or Carbon's notes are let be. Never delivered to the Atom.
/// A secret card's thread gets no notes: Board takes nothing there but the
/// user's decline, and the card's own text says what became of it.
pub(super) async fn reply(board: &dyn Board, me: &Me, message: &Message, resolve: &dyn Resolve) -> Result<()> {
    let Some(root) = message.re.as_deref() else { return Ok(()) };
    let card = cards().iter().find(|c| c.message == root).cloned();
    let secret = match &card {
        Some(card) => card.kind == Kind::Secret,
        None => board.thread(root).await.is_ok_and(|t| t.message.labels.get(ASK_LABEL).is_some_and(|k| k == "secret")),
    };
    let ours = message.by.principal == me.principal
        && message.by.profile.as_deref().is_some_and(|p| p == PROFILE || card.as_ref().is_some_and(|c| p == c.profile));
    if ours {
        return Ok(());
    }
    let note = if !by_user(message, me) {
        // Plain prose: the note is for whoever replied, and must not ping the user.
        "Only the user can answer this card. Carbon sent nothing.".to_owned()
    } else if let Some(card) = card {
        match parse(&card, &message.text) {
            Err(hint) => hint,
            Ok(a) => match answer(board, &card.message, a, resolve).await {
                Ok(Answered::Sent) => return Ok(()),
                Ok(Answered::Already { how }) => format!("This card was already answered ({how}). Carbon sent nothing."),
                Ok(Answered::Pending) => "Another answer to this card is on its way. Carbon sent nothing; reply again if it doesn't land.".into(),
                Ok(Answered::Closed) => "This card is no longer waiting. Carbon sent nothing.".into(),
                Err(e) => format!("Carbon couldn't send that answer: {e:#}"),
            },
        }
    } else {
        "This card is no longer waiting. Carbon sent nothing.".into()
    };
    if secret {
        eprintln!("[atom asks] secret card {root}: {note}");
        return Ok(());
    }
    board.reply(&message.id, &note, &format!("carbon-ask-note-{}", message.id)).await?;
    Ok(())
}

const ALLOW: [&str; 9] = ["allow", "yes", "y", "ok", "okay", "approve", "approved", "lgtm", "go"];
/// Board's own list, since it refuses anything else in a secret card's thread.
const DENY: [&str; 6] = DECLINES;

/// A reply as typed, without the decoration Markdown or a chat adds.
fn plain(text: &str) -> String {
    text.trim().trim_matches(|c: char| matches!(c, '*' | '`' | '_' | '"' | '“' | '”' | '.' | '!' | ' ')).to_lowercase()
}

/// Reads a reply as an answer to `card`, or says how to answer it.
fn parse(card: &Card, text: &str) -> std::result::Result<Answer, String> {
    let said = plain(text);
    match card.kind {
        Kind::Permission | Kind::Plan => {
            let opts = options(&card.ask);
            let by_behavior = |b: &str| opts.iter().find(|o| o["behavior"] == b).map(|o| str_of(o, "id").to_owned());
            let picked = if let Ok(n) = said.parse::<usize>() {
                n.checked_sub(1).and_then(|i| opts.get(i)).map(|o| str_of(o, "id").to_owned())
            } else if let Some(o) = opts.iter().find(|o| plain(str_of(o, "label")) == said) {
                Some(str_of(o, "id").to_owned())
            } else if ALLOW.contains(&said.as_str()) {
                by_behavior("allow")
            } else if DENY.contains(&said.as_str()) {
                by_behavior("deny")
            } else {
                None
            };
            picked.map(Answer::Option).ok_or_else(|| {
                "Carbon couldn't read that as an answer. Reply **allow**, **deny**, or an option's number.".into()
            })
        }
        Kind::Question => parse_questions(&card.ask, text).map(Answer::Questions),
        Kind::Secret if DENY.contains(&said.as_str()) => Ok(Answer::DenySecret),
        Kind::Secret => Err("Carbon didn't use this reply. A secret is provided only in Carbon, on this card; reply **deny** to refuse.".into()),
    }
}

fn parse_questions(ask: &Value, text: &str) -> std::result::Result<HashMap<String, String>, String> {
    let questions = ask["questions"].as_array().cloned().unwrap_or_default();
    let mut given: Vec<(usize, String)> = vec![];
    if questions.len() == 1 {
        given.push((0, text.trim().to_owned()));
    } else {
        for line in text.lines().map(str::trim).filter(|l| !l.is_empty()) {
            let digits: String = line.chars().take_while(char::is_ascii_digit).collect();
            let rest = line[digits.len()..].trim_start_matches(['.', ')', ':']).trim();
            match digits.parse::<usize>().ok().and_then(|n| n.checked_sub(1)).filter(|i| *i < questions.len()) {
                Some(i) if !rest.is_empty() => given.push((i, rest.to_owned())),
                _ => return Err("Carbon couldn't read that as answers. Reply with one line per question, like `1. your answer`.".into()),
            }
        }
    }
    let mut answers = HashMap::new();
    for (i, said) in given {
        let q = &questions[i];
        let labels: Vec<&str> = q["options"].as_array().into_iter().flatten().filter_map(|o| o["label"].as_str()).collect();
        let pick = |part: &str| labels.iter().find(|l| plain(l) == plain(part)).map(|l| l.to_string());
        let free = q["freeText"] != false;
        let answer = if q["multiSelect"] == true {
            let parts: Vec<String> = said.split(',').map(str::trim).filter(|p| !p.is_empty()).map(|p| pick(p).or_else(|| free.then(|| p.to_owned()))).collect::<Option<_>>().unwrap_or_default();
            (!parts.is_empty()).then(|| parts.join(", "))
        } else {
            pick(&said).or_else(|| free.then_some(said.clone()))
        };
        let Some(answer) = answer.filter(|a| !a.is_empty()) else {
            return Err(format!("Carbon couldn't read that as an answer. Pick one of: {}.", labels.join(", ")));
        };
        answers.insert(str_of(q, "question").to_owned(), answer);
    }
    Ok(answers)
}

/// What the app draws for a card in a Board post: enough to answer it with
/// the same controls the session's own card uses. Nothing once it is done.
pub(crate) fn view(message: &str) -> Option<Value> {
    let cards = cards();
    let card = cards.iter().find(|c| c.message == message)?;
    let state = match &card.state {
        State::Open => json!({ "state": "open" }),
        State::Answering { .. } | State::Taken { .. } => json!({ "state": "answering" }),
        State::Done { outcome, .. } => json!({ "state": "done", "outcome": outcome }),
    };
    Some(json!({
        "kind": card.kind,
        "sessionId": card.session,
        "requestId": card.request,
        "task": card.task,
        "ask": card.ask,
        "status": state,
    }))
}

/// The plan `session` last put up as a card on Board, settled or not. A plan
/// approved from another Board client never drew a card in Carbon, which is
/// what saves a plan for the task's Plan view, so the task asks here instead.
pub(crate) fn board_ask_plan(session: &str) -> Option<String> {
    let cards = cards();
    let card = cards.iter().rev().find(|c| c.kind == Kind::Plan && c.session == session)?;
    card.ask["input"]["plan"].as_str().filter(|p| !p.trim().is_empty()).map(str::to_owned)
}

/// Answers a card from the app's Board view, which writes as the user.
pub(crate) async fn board_answer_ask(id: String, option_id: Option<String>, answers: Option<HashMap<String, String>>, deny_secret: Option<bool>) -> Result<Answered> {
    let board = super::board::backend().ok_or_else(|| anyhow::anyhow!("Carbon Board is off."))?;
    let given = match (option_id, answers, deny_secret) {
        (Some(id), None, _) => Answer::Option(id),
        (None, Some(answers), _) => Answer::Questions(answers),
        (None, None, Some(true)) => Answer::DenySecret,
        _ => bail!("Give one answer."),
    };
    answer(board.as_ref(), &id, given, &Sessions).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;
    use crate::board::{
        access::Principal,
        scratch::{self, Scratch},
        engine::Caller,
    };

    const ON: &str = super::super::board::ON;

    /// Records every answer the session would have been sent.
    #[derive(Default)]
    struct Recorder(Mutex<Vec<String>>);

    #[async_trait]
    impl Resolve for Recorder {
        async fn permission(&self, session: &str, request: &str, option: &str) -> Result<()> {
            self.0.lock().unwrap().push(format!("{session}/{request}: {option}"));
            Ok(())
        }
        async fn questions(&self, session: &str, request: &str, answers: HashMap<String, String>) -> Result<()> {
            let mut answers: Vec<_> = answers.into_iter().map(|(q, a)| format!("{q}={a}")).collect();
            answers.sort();
            self.0.lock().unwrap().push(format!("{session}/{request}: {}", answers.join("; ")));
            Ok(())
        }
        async fn deny_secret(&self, session: &str, id: &str) -> Result<()> {
            self.0.lock().unwrap().push(format!("{session}/{id}: deny"));
            Ok(())
        }
    }

    impl Recorder {
        fn sent(&self) -> Vec<String> {
            self.0.lock().unwrap().clone()
        }
    }

    /// A session that refuses every answer with `0`.
    struct Refusing(&'static str);

    #[async_trait]
    impl Resolve for Refusing {
        async fn permission(&self, _: &str, _: &str, _: &str) -> Result<()> {
            bail!("{}", self.0)
        }
        async fn questions(&self, _: &str, _: &str, _: HashMap<String, String>) -> Result<()> {
            bail!("{}", self.0)
        }
        async fn deny_secret(&self, _: &str, _: &str) -> Result<()> {
            bail!("{}", self.0)
        }
    }

    /// The session's turn ends while a Board answer is with it, then the answer fails.
    struct EndsTurn<'a>(&'a dyn Board);

    #[async_trait]
    impl Resolve for EndsTurn<'_> {
        async fn permission(&self, session: &str, _: &str, _: &str) -> Result<()> {
            strand(self.0, &Liveness::default(), session).await?;
            bail!("the session is busy")
        }
        async fn questions(&self, _: &str, _: &str, _: HashMap<String, String>) -> Result<()> {
            unreachable!()
        }
        async fn deny_secret(&self, _: &str, _: &str) -> Result<()> {
            unreachable!()
        }
    }

    /// The cards file every test shares, as one server would.
    fn saved() -> PathBuf {
        SAVED.get_or_init(|| std::env::temp_dir().join(format!("carbon-asks-{}.json", uuid::Uuid::now_v7()))).clone()
    }

    fn on_disk() -> Vec<Card> {
        std::fs::read(saved()).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
    }

    /// Grace, a guest given `can` on `channel` after the card went up.
    fn grace(s: &Scratch, channel: &str, can: &[&str]) -> Caller {
        let grace = Principal::guest("Grace").unwrap();
        s.engine.issue(grace.clone(), "Grace").unwrap();
        let spec = json!({ "principals": [{ "kind": "user", "userId": "guest-grace" }], "can": { channel: can } });
        s.engine.create_grants(&s.user(), &[spec]).unwrap();
        Caller::new(grace, None)
    }

    fn code(answer: crate::board::engine::Answer) -> String {
        answer.map(|_| "ok".to_owned()).unwrap_or_else(|e| e.code)
    }

    fn me() -> Me {
        Me { principal: scratch::owner().id, handle: Some("ada".into()) }
    }

    /// Buildie, whose private channel exists on the scratch board, and a
    /// session id no other test shares, since the cards are process-wide.
    /// Every scratch board numbers its messages from 1, and the cards are
    /// process-wide, so these tests take turns and start from none.
    static TURN: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

    async fn turn() -> tokio::sync::MutexGuard<'static, ()> {
        let guard = TURN.lock().await;
        cards().clear();
        let _ = std::fs::remove_file(saved());
        guard
    }

    async fn buildie(s: &Scratch) -> (Vec<Subject>, String) {
        let mut atom = Subject::test(&uuid::Uuid::now_v7().to_string(), "Buildie");
        let channel = format!("atoms/buildie-{}", &atom.id[atom.id.len() - 8..]);
        s.board.create_private_channel(&channel).await.unwrap();
        atom.board.channel = Some(channel);
        atom.board.on = Some(ON.into());
        let session = atom.session_id.clone();
        (vec![atom], session)
    }

    fn task_of(atom: &str) -> Origin {
        Origin { parent: Some(atom.into()), title: "Fix login".into(), archived: false }
    }

    fn permission(session: &str, request: &str) -> Value {
        json!({ "sessionId": session, "payload": {
            "type": "permission_requested", "requestId": request, "toolUseId": "t1", "toolName": "Bash",
            "description": "Run the tests", "input": { "command": "npm test" },
            "options": [
                { "id": "once", "label": "Allow once", "kind": "once", "behavior": "allow" },
                { "id": "always", "label": "Always allow npm test", "kind": "always_rule", "behavior": "allow" },
                { "id": "deny", "label": "Deny", "kind": "deny", "behavior": "deny" },
            ],
        } })
    }

    fn decided(session: &str, request: &str, label: &str, behavior: &str) -> Value {
        json!({ "sessionId": session, "payload": {
            "type": "permission_decided", "requestId": request, "toolUseId": "t1", "behavior": behavior, "label": label,
        } })
    }

    async fn root(s: &Scratch, session: &str, request: &str) -> Option<Message> {
        let id = cards().iter().find(|c| c.session == session && c.request == request)?.message.clone();
        Some(s.board.thread(&id).await.unwrap().message)
    }

    /// The user replying in a thread, as Board verified them.
    fn reply_as(s: &Scratch, caller: &Caller, re: &str, text: &str) -> Message {
        let answer = s.engine.post(caller, &json!({ "re": re, "text": text })).unwrap();
        serde_json::from_value(answer["message"].clone()).unwrap()
    }

    async fn notes(s: &Scratch, root: &str) -> Vec<String> {
        s.board.thread(root).await.unwrap().replies.into_iter().filter(|m| m.by.profile.as_deref() == Some(PROFILE)).map(|m| m.text).collect()
    }

    #[tokio::test]
    async fn a_tasks_permission_card_answered_in_carbon_updates_the_channel() {
        let _turn = turn().await;
        let s = scratch::open();
        let (subjects, atom) = buildie(&s).await;
        let task = format!("task-{}", uuid::Uuid::now_v7());
        let ctx = Ctx { board: &s.board, subjects: &subjects, on: ON };
        let mut live = Liveness::default();
        note(&ctx, &mut live, "agent_event", &permission(&task, "r1"), Some(task_of(&atom))).await.unwrap();
        let card = root(&s, &task, "r1").await.expect("the card was posted");
        assert_eq!(card.channel, subjects[0].board.channel.clone().unwrap());
        assert_eq!(card.by.profile.as_deref(), Some(profile(&subjects[0], Some(ON)).as_str()));
        assert!(card.text.contains("From the task “Fix login”") && card.text.contains("npm test") && card.text.contains("2. Always allow npm test"));
        assert_eq!(view(&card.id).unwrap()["status"]["state"], "open");

        // Answered in the app: the decision comes back as an event, and the channel's card says so.
        note(&ctx, &mut live, "agent_event", &decided(&task, "r1", "Allow once", "allow"), None).await.unwrap();
        let after = s.board.thread(&card.id).await.unwrap().message;
        assert!(after.text.ends_with("**Answered: Allow once, in Carbon.**"), "{}", after.text);
        assert_eq!(view(&card.id).unwrap()["status"]["state"], "done");

        // A late reply on Board sends nothing, and says why.
        let resolve = Recorder::default();
        let late = reply_as(&s, &s.user(), &card.id, "deny");
        reply(&s.board, &me(), &late, &resolve).await.unwrap();
        assert!(resolve.sent().is_empty());
        assert!(notes(&s, &card.id).await[0].contains("already answered"));
    }

    #[tokio::test]
    async fn a_reply_by_the_user_answers_once_and_the_card_says_where() {
        let _turn = turn().await;
        let s = scratch::open();
        let (subjects, atom) = buildie(&s).await;
        let ctx = Ctx { board: &s.board, subjects: &subjects, on: ON };
        let mut live = Liveness::default();
        // The Atom's own chat asks.
        note(&ctx, &mut live, "agent_event", &permission(&atom, "r1"), None).await.unwrap();
        let card = root(&s, &atom, "r1").await.unwrap();
        assert!(card.text.contains("In my chat"));

        let resolve = Recorder::default();
        let yes = reply_as(&s, &s.user(), &card.id, "**Always allow npm test**");
        reply(&s.board, &me(), &yes, &resolve).await.unwrap();
        assert_eq!(resolve.sent(), vec![format!("{atom}/r1: always")]);
        // A second answer once the session took the first, from either side, sends nothing.
        let again = reply_as(&s, &s.user(), &card.id, "1");
        reply(&s.board, &me(), &again, &resolve).await.unwrap();
        assert_eq!(answer(&s.board, &card.id, Answer::Option("deny".into()), &resolve).await.unwrap(), Answered::Already { how: "answered on Board".into() });
        assert_eq!(resolve.sent().len(), 1);

        // The session's decision retires the app's card and closes this one as answered here.
        note(&ctx, &mut live, "agent_event", &decided(&atom, "r1", "Always allow npm test", "allow"), None).await.unwrap();
        let after = s.board.thread(&card.id).await.unwrap().message;
        assert!(after.text.ends_with("**Answered: Always allow npm test, on Board.**"), "{}", after.text);
    }

    #[tokio::test]
    async fn a_reply_by_anyone_but_the_user_is_refused() {
        let _turn = turn().await;
        let s = scratch::open();
        let (subjects, atom) = buildie(&s).await;
        let ctx = Ctx { board: &s.board, subjects: &subjects, on: ON };
        note(&ctx, &mut Liveness::default(), "agent_event", &permission(&atom, "r1"), None).await.unwrap();
        let card = root(&s, &atom, "r1").await.unwrap();
        let resolve = Recorder::default();

        // Grace, let into the channel after the card went up, can't even see it to reply.
        let grace = grace(&s, &card.channel, &["read", "post"]);
        assert_eq!(code(s.engine.post(&grace, &json!({ "re": card.id, "text": "allow" }))), "message_not_found");
        // An agent writing as the user under a profile of its own is refused with a note.
        let agent = reply_as(&s, &Caller::new(scratch::owner(), Some("claude".into())), &card.id, "allow");
        reply(&s.board, &me(), &agent, &resolve).await.unwrap();
        assert!(resolve.sent().is_empty());
        let refused = notes(&s, &card.id).await;
        assert_eq!(refused.len(), 1);
        assert!(refused[0].starts_with("Only the user can answer"), "{}", refused[0]);
        assert!(!refused[0].contains('@'), "{}", refused[0]);
        assert_eq!(view(&card.id).unwrap()["status"]["state"], "open");
        // Carbon's own notes and the Atom's own replies are let be.
        let own = reply_as(&s, &Caller::new(scratch::owner(), Some(card.by.profile.clone().unwrap())), &card.id, "on it");
        reply(&s.board, &me(), &own, &resolve).await.unwrap();
        assert_eq!(notes(&s, &card.id).await.len(), 1);
    }

    /// Board itself keeps an ask card's thread the owner's, whatever the
    /// channel's grants say now, and posts one only where nobody else reads.
    #[tokio::test]
    async fn board_keeps_an_ask_thread_the_owners() {
        let _turn = turn().await;
        let s = scratch::open();
        let (subjects, atom) = buildie(&s).await;
        let channel = subjects[0].board.channel.clone().unwrap();
        let ctx = Ctx { board: &s.board, subjects: &subjects, on: ON };
        note(&ctx, &mut Liveness::default(), "agent_event", &permission(&atom, "r1"), None).await.unwrap();
        let card = root(&s, &atom, "r1").await.unwrap();
        let ordinary = s.post(json!({ "channel": channel, "text": "an ordinary post" }));

        // A grant made later opens the channel, never the card's history.
        let grace = grace(&s, &channel, &["read", "post", "label"]);
        assert_eq!(code(s.engine.thread(&grace, &card.id, None, None)), "message_not_found");
        let listed = s.engine.channel_messages(&grace, &channel, None, 50).unwrap().to_string();
        assert!(listed.contains("an ordinary post") && !listed.contains("I need your OK"), "{listed}");
        let filters = crate::board::engine::Filters::default();
        let events = s.engine.events(&grace, &filters, Some("0"), std::time::Duration::ZERO, true, None).await.unwrap().to_string();
        assert!(events.contains("an ordinary post") && !events.contains("I need your OK"));
        assert!(s.engine.thread(&s.user(), &card.id, None, None).is_ok());
        // Nor what a mention of it would name in a prompt she reads.
        let her = [grace.principal.id.clone()];
        assert!(s.engine.read_by_all(&ordinary, &her).is_some());
        assert_eq!(s.engine.read_by_all(&card.id, &her), None);
        assert!(s.engine.read_by_all(&card.id, &[scratch::owner().id]).is_some());
        // Nor its files, whether fetched or posted again where she reads.
        let file = s.engine.upload(&s.user(), b"plan", Some("plan.md"), Some("text/markdown")).unwrap()["attachment"]["id"].clone();
        s.engine.post(&s.user(), &json!({ "re": card.id, "text": "", "attachments": [file] })).unwrap();
        assert_eq!(s.engine.attachment(&grace, file.as_str().unwrap()).unwrap_err().code, "attachment_not_found");
        let leaked = s.engine.post(&grace, &json!({ "channel": channel, "text": "mine now", "attachments": [file] }));
        assert_eq!(code(leaked), "attachment_not_found");

        // A shared channel takes no card, checked in the same write that would post it.
        let labels = json!({ ASK_LABEL: "permission" });
        let shared = json!({ "channel": channel, "text": "I need your OK", "labels": labels });
        assert_eq!(code(s.engine.post(&Caller::new(scratch::owner(), Some("buildie".into())), &shared)), "channel_not_private");
        // Nor does anyone but the owner post one, or add or take the label after.
        let private = "atoms/vault";
        s.board.create_private_channel(private).await.unwrap();
        let guest_card = json!({ "channel": private, "text": "I need your OK", "labels": labels });
        assert_ne!(code(s.engine.post(&grace, &guest_card)), "ok");
        let plain = s.post(json!({ "channel": private, "text": "plain" }));
        assert_eq!(code(s.engine.label(&s.user(), &plain, &json!({ "set": labels }))), "reserved_label");
        assert_eq!(code(s.engine.label(&s.user(), &card.id, &json!({ "unset": [ASK_LABEL] }))), "reserved_label");
        assert_eq!(code(s.engine.post(&s.user(), &json!({ "re": card.id, "text": "x", "labels": labels }))), "reserved_label");
    }

    /// A secret card's thread takes the user's decline and nothing else, so a
    /// value typed there is refused before it is written.
    #[tokio::test]
    async fn a_secret_cards_thread_takes_only_a_decline() {
        let _turn = turn().await;
        let s = scratch::open();
        let (subjects, atom) = buildie(&s).await;
        let ctx = Ctx { board: &s.board, subjects: &subjects, on: ON };
        let task = format!("task-{}", uuid::Uuid::now_v7());
        let id = crate::secrets::test_request(&task);
        let pending = json!({ "sessionId": task, "requests": crate::secrets::for_session(&task, true) });
        note(&ctx, &mut Liveness::default(), "secret_requests_changed", &pending, Some(task_of(&atom))).await.unwrap();
        let card = root(&s, &task, &id).await.unwrap();

        let pasted = "sk-pasted-fixture-0042";
        assert_eq!(code(s.engine.post(&s.user(), &json!({ "re": card.id, "text": pasted }))), "secret_card");
        assert_eq!(code(s.engine.post(&Caller::new(scratch::owner(), Some(PROFILE.into())), &json!({ "re": card.id, "text": pasted }))), "secret_card");
        assert_eq!(code(s.engine.post(&Caller::new(scratch::owner(), Some(PROFILE.into())), &json!({ "re": card.id, "text": "deny" }))), "secret_card");
        // The decline lands, and can't be edited into anything else.
        let no = reply_as(&s, &s.user(), &card.id, "Deny.");
        assert_eq!(code(s.engine.edit(&s.user(), &no.id, &json!({ "text": pasted }))), "secret_card");
        assert_eq!(code(s.engine.label(&s.user(), &no.id, &json!({ "set": { "note": pasted } }))), "secret_card");
        let resolve = Recorder::default();
        reply(&s.board, &me(), &no, &resolve).await.unwrap();
        assert_eq!(resolve.sent(), vec![format!("{task}/{id}: deny")]);
        assert!(notes(&s, &card.id).await.is_empty());
        let log = std::fs::read_to_string(s.dir.join("log.jsonl")).unwrap();
        assert!(log.contains("I need a secret") && !log.contains(pasted));
    }

    #[tokio::test]
    async fn a_shared_channel_gets_no_card() {
        let _turn = turn().await;
        let s = scratch::open();
        let (subjects, atom) = buildie(&s).await;
        let channel = subjects[0].board.channel.clone().unwrap();
        s.engine.issue(Principal::guest("Grace").unwrap(), "Grace").unwrap();
        let spec = json!({ "principals": [{ "kind": "user", "userId": "guest-grace" }], "can": { channel.clone(): ["read"] } });
        s.engine.create_grants(&s.user(), &[spec]).unwrap();
        let ctx = Ctx { board: &s.board, subjects: &subjects, on: ON };
        let task = format!("task-{}", uuid::Uuid::now_v7());
        note(&ctx, &mut Liveness::default(), "agent_event", &permission(&task, "r1"), Some(task_of(&atom))).await.unwrap();
        assert!(root(&s, &task, "r1").await.is_none());
        assert!(s.board.threads(&channel, 10).await.unwrap()["threads"].as_array().is_none_or(|t| t.is_empty()));
        // A grandchild's ask stays with the task that started it, as in the app (#273).
        let grandchild = format!("grandchild-{}", uuid::Uuid::now_v7());
        note(&ctx, &mut Liveness::default(), "agent_event", &permission(&grandchild, "r1"), Some(task_of(&task))).await.unwrap();
        assert!(root(&s, &grandchild, "r1").await.is_none());
    }

    #[tokio::test]
    async fn questions_and_plans_are_answered_by_reply() {
        let _turn = turn().await;
        let s = scratch::open();
        let (subjects, atom) = buildie(&s).await;
        let ctx = Ctx { board: &s.board, subjects: &subjects, on: ON };
        let mut live = Liveness::default();
        let questions = json!({ "sessionId": atom, "payload": { "type": "questions_asked", "requestId": "q1", "toolUseId": "t2", "questions": [
            { "question": "Which database?", "header": "Database", "multiSelect": false, "freeText": true,
              "options": [{ "label": "Postgres" }, { "label": "SQLite" }] },
            { "question": "Which checks?", "header": "Checks", "multiSelect": true, "freeText": false,
              "options": [{ "label": "Lint" }, { "label": "Types" }] },
        ] } });
        note(&ctx, &mut live, "agent_event", &questions, None).await.unwrap();
        let card = root(&s, &atom, "q1").await.unwrap();
        let resolve = Recorder::default();
        let bad = reply_as(&s, &s.user(), &card.id, "1. postgres\n2. Lint, Docs");
        reply(&s.board, &me(), &bad, &resolve).await.unwrap();
        assert!(resolve.sent().is_empty() && notes(&s, &card.id).await[0].contains("Pick one of: Lint, Types"));
        let good = reply_as(&s, &s.user(), &card.id, "1. postgres\n2) lint, TYPES");
        reply(&s.board, &me(), &good, &resolve).await.unwrap();
        assert_eq!(resolve.sent(), vec![format!("{atom}/q1: Which checks?=Lint, Types; Which database?=Postgres")]);
        let decided = json!({ "sessionId": atom, "payload": { "type": "permission_decided", "requestId": "q1", "label": "Answered", "automatic": false } });
        note(&ctx, &mut live, "agent_event", &decided, None).await.unwrap();
        let after = s.board.thread(&card.id).await.unwrap().message;
        assert!(after.text.ends_with("**Answered: Postgres · Lint, Types, on Board.**"), "{}", after.text);

        let plan = json!({ "sessionId": atom, "payload": { "type": "permission_requested", "requestId": "p1", "toolUseId": "t3",
            "toolName": "ExitPlanMode", "input": { "plan": "1. Add the table\n2. Migrate" },
            "options": [{ "id": "yes", "label": "Approve", "kind": "once", "behavior": "allow" }, { "id": "no", "label": "Keep planning", "kind": "deny", "behavior": "deny" }] } });
        note(&ctx, &mut live, "agent_event", &plan, None).await.unwrap();
        let card = root(&s, &atom, "p1").await.unwrap();
        assert!(card.text.starts_with("Plan to approve") && card.text.contains("2. Migrate"));
        assert_eq!(view(&card.id).unwrap()["kind"], "plan");
        let ok = reply_as(&s, &s.user(), &card.id, "Approve.");
        reply(&s.board, &me(), &ok, &resolve).await.unwrap();
        assert_eq!(resolve.sent().last().unwrap(), &format!("{atom}/p1: yes"));
        // No card drew in Carbon, so the task's Plan view reads the plan from here.
        let decided = json!({ "sessionId": atom, "payload": { "type": "permission_decided", "requestId": "p1", "label": "Approve", "automatic": false } });
        note(&ctx, &mut live, "agent_event", &decided, None).await.unwrap();
        assert_eq!(board_ask_plan(&atom).as_deref(), Some("1. Add the table\n2. Migrate"));
        assert_eq!(board_ask_plan("someone-else"), None);
    }

    #[tokio::test]
    async fn a_turn_that_ends_takes_its_card_away() {
        let _turn = turn().await;
        let s = scratch::open();
        let (subjects, atom) = buildie(&s).await;
        let ctx = Ctx { board: &s.board, subjects: &subjects, on: ON };
        let mut live = Liveness::default();
        note(&ctx, &mut live, "session_status", &json!({ "sessionId": atom, "status": "in_progress" }), None).await.unwrap();
        note(&ctx, &mut live, "agent_event", &permission(&atom, "r1"), None).await.unwrap();
        note(&ctx, &mut live, "session_status", &json!({ "sessionId": atom, "status": "completed" }), None).await.unwrap();
        let card = root(&s, &atom, "r1").await.unwrap();
        assert!(card.text.ends_with("**No longer waiting.**"), "{}", card.text);
    }

    /// The whole secret flow behind a channel card: the value goes through
    /// Carbon's own hand-off, and nothing of it reaches Board's log, the card
    /// or what the app is sent to draw it.
    #[tokio::test]
    async fn a_secret_never_reaches_the_board() {
        let _turn = turn().await;
        let s = scratch::open();
        let (subjects, atom) = buildie(&s).await;
        let ctx = Ctx { board: &s.board, subjects: &subjects, on: ON };
        let mut live = Liveness::default();
        let events: Arc<Mutex<Vec<Value>>> = Arc::default();
        let seen = events.clone();
        let sink = crate::sink::Sink::new(move |event, value| {
            if event == "secret_requests_changed" {
                seen.lock().unwrap().push(value);
            }
        });
        let task = format!("task-{}", uuid::Uuid::now_v7());
        let id = crate::secrets::test_request(&task);
        let pending = json!({ "sessionId": task, "requests": crate::secrets::for_session(&task, true) });
        note(&ctx, &mut live, "secret_requests_changed", &pending, Some(task_of(&atom))).await.unwrap();
        let card = root(&s, &task, &id).await.unwrap();
        assert!(card.text.contains("I need a secret") && card.text.contains("Fields: Token"));
        assert!(card.text.contains("It goes to a command:\n\n```\n/usr/bin/true\n```"), "{}", card.text);

        // Pasted as a reply, a value is refused before Board writes it.
        let pasted = "sk-pasted-not-used";
        assert_eq!(code(s.engine.post(&s.user(), &json!({ "re": card.id, "text": pasted }))), "secret_card");

        // Provided through the hand-off, as the channel card's form sends it.
        let value = "synthetic-board-secret-4821";
        crate::secrets::answer(&task, &id, HashMap::from([("TOKEN".into(), value.into())]), false, true, &sink).await.unwrap();
        for _ in 0..100 {
            if crate::secrets::for_session(&task, true).iter().all(|r| r.state != "running") {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        let changes = events.lock().unwrap().clone();
        assert!(!changes.is_empty());
        for change in changes {
            note(&ctx, &mut live, "secret_requests_changed", &change, None).await.unwrap();
        }
        let after = s.board.thread(&card.id).await.unwrap().message;
        assert!(after.text.ends_with("**Provided.**"), "{}", after.text);
        let log = std::fs::read_to_string(s.dir.join("log.jsonl")).unwrap();
        assert!(log.contains("I need a secret") && !log.contains(value) && !log.contains(pasted));
        assert!(!view(&card.id).unwrap().to_string().contains(value));
    }

    /// Whichever side the session took names the card, even when the other's
    /// decision lands while a Board answer is still with the session.
    #[tokio::test]
    async fn the_side_the_session_took_names_the_card() {
        let _turn = turn().await;
        let s = scratch::open();
        let (subjects, atom) = buildie(&s).await;
        let ctx = Ctx { board: &s.board, subjects: &subjects, on: ON };
        let mut live = Liveness::default();

        // Board wins: its own decision lands before its answer comes back.
        note(&ctx, &mut live, "agent_event", &permission(&atom, "r1"), None).await.unwrap();
        let card = root(&s, &atom, "r1").await.unwrap();
        claim(&card.id, &Answer::Option("once".into())).unwrap().unwrap();
        assert_eq!(answer(&s.board, &card.id, Answer::Option("deny".into()), &Recorder::default()).await.unwrap(), Answered::Pending);
        note(&ctx, &mut live, "agent_event", &decided(&atom, "r1", "Allow once", "allow"), None).await.unwrap();
        finish(&s.board, &card.id, Outcome::Sent).await;
        let after = s.board.thread(&card.id).await.unwrap().message;
        assert!(after.text.ends_with("**Answered: Allow once, on Board.**"), "{}", after.text);

        // Carbon wins: its decision lands while Board's answer travels, which the session then refuses.
        note(&ctx, &mut live, "agent_event", &permission(&atom, "r2"), None).await.unwrap();
        let card = root(&s, &atom, "r2").await.unwrap();
        claim(&card.id, &Answer::Option("deny".into())).unwrap().unwrap();
        note(&ctx, &mut live, "agent_event", &decided(&atom, "r2", "Always allow npm test", "allow"), None).await.unwrap();
        assert_eq!(view(&card.id).unwrap()["status"]["state"], "answering");
        finish(&s.board, &card.id, Outcome::Closed).await;
        let after = s.board.thread(&card.id).await.unwrap().message;
        assert!(after.text.ends_with("**Answered: Always allow npm test, in Carbon.**"), "{}", after.text);
        // A settled card never moves again, whatever comes back late.
        finish(&s.board, &card.id, Outcome::Failed).await;
        assert_eq!(view(&card.id).unwrap()["status"]["state"], "done");
    }

    /// A Board answer the session refused for a reason that leaves the ask open
    /// gives the card back, so the next answer, from either side, goes through.
    #[tokio::test]
    async fn a_failed_answer_can_be_tried_again() {
        let _turn = turn().await;
        let s = scratch::open();
        let (subjects, atom) = buildie(&s).await;
        let ctx = Ctx { board: &s.board, subjects: &subjects, on: ON };
        note(&ctx, &mut Liveness::default(), "agent_event", &permission(&atom, "r1"), None).await.unwrap();
        let card = root(&s, &atom, "r1").await.unwrap();
        let failed = answer(&s.board, &card.id, Answer::Option("once".into()), &Refusing("the session is busy")).await;
        assert!(failed.unwrap_err().to_string().contains("busy"));
        assert_eq!(view(&card.id).unwrap()["status"]["state"], "open");
        let resolve = Recorder::default();
        assert_eq!(answer(&s.board, &card.id, Answer::Option("once".into()), &resolve).await.unwrap(), Answered::Sent);
        assert_eq!(resolve.sent(), vec![format!("{atom}/r1: once")]);
        // A refusal saying the ask is gone closes the card instead.
        note(&ctx, &mut Liveness::default(), "agent_event", &permission(&atom, "r2"), None).await.unwrap();
        let card = root(&s, &atom, "r2").await.unwrap();
        let gone = answer(&s.board, &card.id, Answer::Option("once".into()), &Refusing("no running session r2")).await;
        assert_eq!(gone.unwrap(), Answered::Closed);
        assert!(s.board.thread(&card.id).await.unwrap().message.text.ends_with("**No longer waiting.**"));
    }

    /// A turn that ends while a Board answer is in flight closes the card when
    /// that answer fails, since nothing is left to answer a reopened one.
    #[tokio::test]
    async fn a_failed_answer_after_the_turn_ended_closes_the_card() {
        let _turn = turn().await;
        let s = scratch::open();
        let (subjects, atom) = buildie(&s).await;
        let ctx = Ctx { board: &s.board, subjects: &subjects, on: ON };
        note(&ctx, &mut Liveness::default(), "agent_event", &permission(&atom, "r1"), None).await.unwrap();
        let card = root(&s, &atom, "r1").await.unwrap();
        let failed = answer(&s.board, &card.id, Answer::Option("once".into()), &EndsTurn(&s.board)).await;
        assert!(failed.unwrap_err().to_string().contains("busy"));
        assert_eq!(view(&card.id).unwrap()["status"]["state"], "done");
        assert!(s.board.thread(&card.id).await.unwrap().message.text.ends_with("**No longer waiting.**"));
    }

    /// A settled card stays on disk until Board has the edit, and a restart
    /// between the two writes still gets it there.
    #[tokio::test]
    async fn an_outcome_board_missed_is_published_after_a_restart() {
        let _turn = turn().await;
        let s = scratch::open();
        let (subjects, atom) = buildie(&s).await;
        let ctx = Ctx { board: &s.board, subjects: &subjects, on: ON };
        let mut live = Liveness::default();
        note(&ctx, &mut live, "agent_event", &permission(&atom, "r1"), None).await.unwrap();
        note(&ctx, &mut live, "agent_event", &permission(&atom, "r2"), None).await.unwrap();
        let (settled, open) = (root(&s, &atom, "r1").await.unwrap(), root(&s, &atom, "r2").await.unwrap());

        s.engine.fail_writes(true);
        note(&ctx, &mut live, "agent_event", &decided(&atom, "r1", "Allow once", "allow"), None).await.unwrap();
        assert!(on_disk().iter().any(|c| c.message == settled.id && c.state == State::Done { outcome: "Answered: Allow once, in Carbon".into(), published: false }));

        // The server stops here. The next one finds both cards and tells Board.
        cards().clear();
        s.engine.fail_writes(false);
        cards().extend(leftovers(&saved()));
        publish_all(&s.board).await;
        let text = |id: &str| s.engine.thread(&s.user(), id, None, None).unwrap()["message"]["text"].as_str().unwrap().to_owned();
        assert!(text(&settled.id).ends_with("**Answered: Allow once, in Carbon.**"), "{}", text(&settled.id));
        assert!(text(&open.id).ends_with("**No longer waiting: Carbon restarted.**"), "{}", text(&open.id));
        assert!(on_disk().is_empty());
    }

    /// A long answer, which fits Board as a reply on its own, still leaves a
    /// card whose settled text Board takes, even when the card itself is long.
    #[tokio::test]
    async fn a_long_answer_still_settles_the_card() {
        let _turn = turn().await;
        let s = scratch::open();
        let (subjects, atom) = buildie(&s).await;
        let ctx = Ctx { board: &s.board, subjects: &subjects, on: ON };
        let mut live = Liveness::default();
        let long = "Ship it on Thursday, after the migration. ".repeat(220);
        let question = "Which day do we ship? ".repeat(90);
        let questions = json!({ "sessionId": atom, "payload": { "type": "questions_asked", "requestId": "q1", "toolUseId": "t2", "questions": [
            { "question": question, "header": "Ship day", "multiSelect": false, "freeText": true, "options": [{ "label": "Tuesday" }] },
        ] } });
        note(&ctx, &mut live, "agent_event", &questions, None).await.unwrap();
        let card = root(&s, &atom, "q1").await.unwrap();
        let resolve = Recorder::default();
        let given = reply_as(&s, &s.user(), &card.id, &long);
        assert!(length(&card.text) + length(&long) > TEXT_MAX);
        reply(&s.board, &me(), &given, &resolve).await.unwrap();
        assert_eq!(resolve.sent().len(), 1);
        let decided = json!({ "sessionId": atom, "payload": { "type": "permission_decided", "requestId": "q1", "label": "Answered", "automatic": false } });
        note(&ctx, &mut live, "agent_event", &decided, None).await.unwrap();
        let after = s.board.thread(&card.id).await.unwrap().message.text;
        assert!(length(&after) <= TEXT_MAX && after.ends_with("…, on Board.**"), "{}", &after[after.len() - 80..]);
        assert!(on_disk().is_empty());
        // The card's own text gives way when even a short outcome won't fit.
        let full = "x".repeat(TEXT_MAX);
        let settled = settled_text(&full, "No longer waiting");
        assert!(length(&settled) <= TEXT_MAX && settled.ends_with("…\n\n---\n**No longer waiting.**"));
    }

    /// A reply in a card's thread is never an Atom's prompt, even once the
    /// card has left Carbon's memory: Board's label on the root says so.
    #[tokio::test]
    async fn an_old_cards_thread_is_still_a_cards() {
        let _turn = turn().await;
        let s = scratch::open();
        let (subjects, atom) = buildie(&s).await;
        let ctx = Ctx { board: &s.board, subjects: &subjects, on: ON };
        let mut live = Liveness::default();
        note(&ctx, &mut live, "agent_event", &permission(&atom, "r1"), None).await.unwrap();
        note(&ctx, &mut live, "agent_event", &decided(&atom, "r1", "Allow once", "allow"), None).await.unwrap();
        note(&ctx, &mut live, "agent_event", &permission(&atom, "r2"), None).await.unwrap();
        let (old, restarted) = (root(&s, &atom, "r1").await.unwrap(), root(&s, &atom, "r2").await.unwrap());
        // A restart closes the open one, and the next forgets both.
        cards().clear();
        cards().extend(leftovers(&saved()));
        publish_all(&s.board).await;
        cards().clear();

        let ordinary = s.post(json!({ "channel": old.channel, "text": "hello" }));
        assert!(!is_ask_thread(&s.board, &ordinary).await);
        let resolve = Recorder::default();
        for card in [&old, &restarted] {
            assert!(is_ask_thread(&s.board, &card.id).await);
            let late = reply_as(&s, &s.user(), &card.id, "allow");
            reply(&s.board, &me(), &late, &resolve).await.unwrap();
            assert!(notes(&s, &card.id).await[0].contains("no longer waiting"));
        }
        assert!(resolve.sent().is_empty());
    }

    #[test]
    fn a_secret_cards_command_keeps_its_quoting() {
        let words = json!(["sh", "-c", "test -n \"$T\" && echo it's here"]);
        assert_eq!(json_words(&words), r#"sh -c 'test -n "$T" && echo it'\''s here'"#);
    }

    #[test]
    fn replies_read_as_the_answer_they_name() {
        let card = Card {
            message: "1".into(), profile: "buildie".into(), session: "s".into(), request: "r".into(), kind: Kind::Permission,
            task: None, text: String::new(), ask: permission("s", "r")["payload"].clone(), state: State::Open, channel: String::new(),
        };
        assert_eq!(parse(&card, "Allow!"), Ok(Answer::Option("once".into())));
        assert_eq!(parse(&card, "`no`"), Ok(Answer::Option("deny".into())));
        assert_eq!(parse(&card, "2"), Ok(Answer::Option("always".into())));
        assert_eq!(parse(&card, "always allow NPM TEST"), Ok(Answer::Option("always".into())));
        assert!(parse(&card, "4").is_err() && parse(&card, "maybe later").is_err());
        let secret = Card { kind: Kind::Secret, ..card };
        assert_eq!(parse(&secret, "Deny"), Ok(Answer::DenySecret));
        assert!(parse(&secret, "allow").is_err());
    }
}
