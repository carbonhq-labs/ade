//! A child session's questions, told to the session that started it (#473).
//! Nobody may be watching a spawned session, so a question card there can wait
//! for hours. When one opens, its parent gets a notice through the durable
//! agent inbox, and `carbon session answer` lets it reply from the CLI.
//!
//! Questions only. A permission prompt is never routed: it stays with the user.
//! Nor is anything pi asks: pi has no permission system, so its extensions gate
//! actions through the same dialogs (a `confirm` like "Run rm -rf build?"),
//! and nothing on the wire tells consent from a question.
//!
//! One inbox identity per question, derived from the child and the request,
//! so the inbox's own dedupe means a notice is never sent twice, restarts
//! included. A question that closes while its notice is still only accepted
//! withdraws the notice.
use super::inbox;
use crate::{events::MessageSender, peer, session::manager, sink::Sink, store};
use anyhow::{bail, Context, Result};
use carbon_proto::{OperationReceipt, QuestionAnswer, QuestionRequest, Response};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashMap},
    sync::{LazyLock, Mutex, OnceLock},
};
use tokio::sync::mpsc;

/// Every notice's request ID starts with this, which is how startup finds them.
const PREFIX: &str = "child-question:";

/// Open question cards by session, then request ID: the payload as emitted.
/// Fed synchronously from `Sink::emit`, so a read right after a card opens or
/// closes already sees it.
static OPEN: LazyLock<Mutex<HashMap<String, BTreeMap<String, Value>>>> = LazyLock::new(Default::default);

enum Change {
    Opened { session: String, request: String },
    Closed { session: String, request: String, why: &'static str },
}

static QUEUE: OnceLock<mpsc::UnboundedSender<Change>> = OnceLock::new();

/// Called for every emitted event. Cheap for anything but the three it reads.
pub(crate) fn observe(event: &str, value: &Value) {
    if event != "agent_event" || !value["subagent"].is_null() {
        return;
    }
    let Some(session) = value["sessionId"].as_str() else { return };
    let payload = &value["payload"];
    let mut changes = Vec::new();
    {
        let mut open = OPEN.lock().unwrap();
        match payload["type"].as_str() {
            Some("questions_asked") => {
                if value["harness"] == "pi" {
                    return;
                }
                let Some(request) = payload["requestId"].as_str() else { return };
                open.entry(session.into()).or_default().insert(request.into(), payload.clone());
                changes.push(Change::Opened { session: session.into(), request: request.into() });
            }
            Some("permission_decided") => {
                let Some(request) = payload["requestId"].as_str() else { return };
                let Some(cards) = open.get_mut(session) else { return };
                if cards.remove(request).is_some() {
                    changes.push(Change::Closed {
                        session: session.into(),
                        request: request.into(),
                        why: "The question was answered before this notice was delivered.",
                    });
                }
                if cards.is_empty() {
                    open.remove(session);
                }
            }
            // A blocking question holds its turn, so one still open when the
            // turn ends was withdrawn with it. A question that can be answered
            // by the next message outlives the turn by design.
            Some("turn_completed") => {
                let Some(cards) = open.get_mut(session) else { return };
                cards.retain(|request, card| {
                    let keep = card["replyAsMessage"] == true;
                    if !keep {
                        changes.push(Change::Closed {
                            session: session.into(),
                            request: request.clone(),
                            why: "The question closed with its turn before this notice was delivered.",
                        });
                    }
                    keep
                });
                if cards.is_empty() {
                    open.remove(session);
                }
            }
            _ => return,
        }
    }
    if let Some(queue) = QUEUE.get() {
        for change in changes {
            let _ = queue.send(change);
        }
    }
}

fn open_card(session: &str, request: &str) -> Option<Value> {
    OPEN.lock().unwrap().get(session)?.get(request).cloned()
}

/// The inbox identity of the notice for one question. Readable where it fits
/// the inbox's 256-byte limit, which every harness's request ID does today.
fn notice_id(session: &str, request: &str) -> String {
    let id = format!("{PREFIX}{session}:{request}");
    if id.len() <= 256 {
        return id;
    }
    format!("{PREFIX}{}", super::receipts::hash(id.as_bytes()))
}

/// Starts the worker that files and withdraws notices. One worker, in event
/// order, so a question answered at once is withdrawn after it was filed.
pub(super) fn start() {
    let (tx, mut rx) = mpsc::unbounded_channel();
    if QUEUE.set(tx).is_err() {
        return;
    }
    tokio::spawn(async move {
        while let Some(change) = rx.recv().await {
            let result = match &change {
                Change::Opened { session, request } => notify(session, request).await,
                Change::Closed { session, request, why } => {
                    inbox::withdraw(&notice_id(session, request), why).await.map(|_| ())
                }
            };
            if let Err(error) = result {
                eprintln!("[child question err] {error:#}");
            }
        }
    });
}

/// A deleted session's questions die with it, and nothing emits a closing
/// event once its index row is gone.
pub(crate) async fn forget(session: &str) -> Result<()> {
    let requests: Vec<String> = OPEN.lock().unwrap().remove(session).map(|c| c.into_keys().collect()).unwrap_or_default();
    for request in requests {
        inbox::withdraw(&notice_id(session, &request), "The session that asked was deleted before this notice was delivered.").await?;
    }
    Ok(())
}

/// No child outlives the server that ran it, so no question does either.
pub(super) async fn recover_startup() -> Result<()> {
    inbox::withdraw_all(PREFIX, "The server restarted, and the question closed with its session's process.").await
}

/// Who hears of `child`'s questions: the session that delegated its unfinished
/// task, else the session that created it.
async fn parent_of(child: &store::SessionIndexItem) -> Result<Option<String>> {
    Ok(super::tasks::delegator(&child.session_id).await?.or_else(|| child.parent_session_id.clone()))
}

/// Files the notice for one question, where the session has a parent here to
/// tell and that parent is not an Atom, whose Board channel already shows the
/// question to the user.
async fn notify(session: &str, request: &str) -> Result<()> {
    let Some(card) = open_card(session, request) else { return Ok(()) };
    let Some(child) = store::get_session_index_item(session).await? else { return Ok(()) };
    let Some(parent) = parent_of(&child).await? else { return Ok(()) };
    let Some(parent_item) = store::get_session_index_item(&parent).await? else { return Ok(()) };
    if parent_item.archived {
        return Ok(());
    }
    #[cfg(any(feature = "serve", feature = "desktop"))]
    if crate::atoms::is_atom(&parent).await {
        return Ok(());
    }
    let id = notice_id(session, request);
    if inbox::find(&id).await?.is_some() {
        return Ok(());
    }
    let sender = MessageSender { session_id: session.into(), title: child.title.clone(), machine: None };
    let prompt = super::attribute(&notice(session, &child.title, request, &card), Some(&sender));
    let receipt = OperationReceipt { request_id: id.clone(), operation_id: id, session_id: parent, worktree_name: None };
    manager().accept_inbox(&receipt, &prompt, Some(sender)).await?;
    Ok(())
}

/// What the parent reads: who asked, the questions themselves, and the two
/// commands that read and answer them.
fn notice(session: &str, title: &str, request: &str, card: &Value) -> String {
    let situation = if card["replyAsMessage"] == true {
        "asked a question and is still working. It takes the answer as its next message"
    } else {
        "is blocked on a question and cannot continue until it is answered"
    };
    let mut text = format!("Your child session \"{title}\" ({session}) {situation}.\n");
    for (n, question) in card["questions"].as_array().into_iter().flatten().enumerate() {
        let header = question["header"].as_str().map(|h| format!(" [{h}]")).unwrap_or_default();
        let multi = if question["multiSelect"] == true { " (several allowed, comma-separated)" } else { "" };
        text.push_str(&format!("\nQuestion {}{header}: {}{multi}\n", n + 1, question["question"].as_str().unwrap_or_default()));
        for option in question["options"].as_array().into_iter().flatten() {
            let label = option["label"].as_str().unwrap_or_default();
            match option["description"].as_str() {
                Some(description) => text.push_str(&format!("  - {label}: {description}\n")),
                None => text.push_str(&format!("  - {label}\n")),
            }
        }
        if question["freeText"] == false {
            text.push_str("  Only one of these labels is accepted.\n");
        }
    }
    text.push_str(&format!(
        "\nAnswer it when the answer follows from the task or the user's instructions; otherwise ask the user first, then answer it. Give an option's label or your own words:\n  carbon session answer {session} {request} --answer 1=\"<answer>\"\nRead it again with `carbon session questions {session}`. If it is no longer listed, it was answered or withdrawn.",
    ));
    text
}

/// `carbon session questions` and `carbon session answer`.
pub(super) async fn request(request: QuestionRequest, app: &Sink) -> Result<Response> {
    match request {
        QuestionRequest::List { session_id, .. } => {
            let cards: Vec<Value> = OPEN.lock().unwrap().get(&session_id).map(|c| c.values().map(view).collect()).unwrap_or_default();
            Ok(Response::Questions { data: json!({ "sessionId": session_id, "questions": cards }) })
        }
        QuestionRequest::Answer { session_id, request_id, answers, from_session_id } => {
            let child = store::get_session_index_item(&session_id).await?.context("no such session on this server")?;
            let delegator = super::tasks::delegator(&session_id).await?;
            let parents = [delegator.as_deref(), child.parent_session_id.as_deref()];
            check_caller(from_session_id.as_deref(), &parents).await?;
            let card = open_card(&session_id, &request_id).with_context(|| format!(
                "no open question {request_id} in session {session_id}: it was answered or withdrawn, or it is a permission prompt, which only the user answers"
            ))?;
            let answers = keyed(&card, &answers)?;
            manager().answer_questions(&session_id, &request_id, answers, app).await?;
            inbox::withdraw(&notice_id(&session_id, &request_id), "The question was answered before this notice was delivered.").await?;
            Ok(Response::Questions { data: json!({ "sessionId": session_id, "answered": request_id }) })
        }
    }
}

/// A card as the CLI prints it.
fn view(card: &Value) -> Value {
    json!({
        "requestId": card["requestId"],
        "replyAsMessage": card["replyAsMessage"] == true,
        "questions": card["questions"],
    })
}

/// A caller inside a session must be the session that created the child or
/// delegated it a task, as the kernel shows it. A terminal is the user, and a
/// caller dropping its session ID to pass as one is refused: its process runs
/// under some session's agent all the same.
async fn check_caller(claimed: Option<&str>, parents: &[Option<&str>]) -> Result<()> {
    let Some(claimed) = claimed else {
        return match peer::inside_a_session().await {
            Some(false) => Ok(()),
            Some(true) => bail!("this caller runs inside a Carbon session but names none: answer from the session that started this one, with CARBON_SESSION_ID set"),
            None => bail!("could not check where this caller runs, since a session is busy: try again"),
        };
    };
    if !parents.contains(&Some(claimed)) {
        bail!("only the session that started this one or delegated it a task, or the user, can answer its questions");
    }
    if peer::verified_session(Some(claimed)).await.is_none() {
        bail!("this caller is not verified as session {claimed}: answer from inside that session, or from a terminal");
    }
    Ok(())
}

/// Turns answers by position into the map the harness matches on: each
/// question's own text.
fn keyed(card: &Value, answers: &[QuestionAnswer]) -> Result<HashMap<String, String>> {
    let questions = card["questions"].as_array().context("this card holds no questions")?;
    let mut keyed = HashMap::new();
    for answer in answers {
        let question = (answer.question as usize)
            .checked_sub(1)
            .and_then(|i| questions.get(i))
            .with_context(|| format!("question {} does not exist: this card has {}", answer.question, questions.len()))?;
        let text = question["question"].as_str().context("a question without text")?;
        if question["freeText"] == false {
            let labels: Vec<&str> = question["options"].as_array().into_iter().flatten().filter_map(|o| o["label"].as_str()).collect();
            let picked: Vec<&str> = if question["multiSelect"] == true { answer.answer.split(',').map(str::trim).collect() } else { vec![answer.answer.as_str()] };
            if let Some(bad) = picked.iter().find(|p| !labels.contains(p)) {
                bail!("question {} takes only its own labels ({}), not {bad:?}", answer.question, labels.join(", "));
            }
        }
        if keyed.insert(text.to_owned(), answer.answer.clone()).is_some() {
            bail!("question {} is answered twice", answer.question);
        }
    }
    Ok(keyed)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn asked(session: &str, request: &str, reply_as_message: bool) -> Value {
        json!({"sessionId": session, "subagent": null, "payload": {
            "type": "questions_asked", "requestId": request, "toolUseId": "tool", "replyAsMessage": reply_as_message,
            "questions": [
                {"question": "Tabs or spaces?", "header": "Indent", "multiSelect": false, "freeText": true,
                 "options": [{"label": "Tabs", "description": "One tab"}, {"label": "Spaces", "description": null}]},
                {"question": "Which checks?", "header": null, "multiSelect": true, "freeText": false,
                 "options": [{"label": "lint"}, {"label": "test"}]},
            ],
        }})
    }

    fn event(session: &str, payload: Value) -> Value {
        json!({"sessionId": session, "subagent": null, "payload": payload})
    }

    fn open(session: &str) -> Vec<String> {
        OPEN.lock().unwrap().get(session).map(|c| c.keys().cloned().collect()).unwrap_or_default()
    }

    #[test]
    fn a_decision_or_the_turn_ending_closes_a_blocking_question() {
        let session = uuid::Uuid::now_v7().to_string();
        observe("agent_event", &asked(&session, "a", false));
        observe("agent_event", &asked(&session, "b", false));
        observe("agent_event", &asked(&session, "c", true));
        assert_eq!(open(&session), ["a", "b", "c"]);
        observe("agent_event", &event(&session, json!({"type": "permission_decided", "requestId": "a"})));
        assert_eq!(open(&session), ["b", "c"]);
        observe("agent_event", &event(&session, json!({"type": "turn_completed"})));
        // A question the next message can answer outlives its turn.
        assert_eq!(open(&session), ["c"]);
    }

    #[test]
    fn a_pi_dialog_is_never_a_routed_question() {
        let session = uuid::Uuid::now_v7().to_string();
        let mut dialog = asked(&session, "confirm", false);
        dialog["harness"] = json!("pi");
        observe("agent_event", &dialog);
        assert!(open(&session).is_empty());
    }

    #[tokio::test]
    async fn forgetting_a_deleted_session_drops_its_open_questions() {
        let session = uuid::Uuid::now_v7().to_string();
        observe("agent_event", &asked(&session, "q", true));
        OPEN.lock().unwrap().get_mut(&session).unwrap().clear();
        forget(&session).await.unwrap();
        assert!(open(&session).is_empty());
    }

    #[test]
    fn permission_prompts_and_subagent_events_are_not_questions() {
        let session = uuid::Uuid::now_v7().to_string();
        observe("agent_event", &event(&session, json!({"type": "permission_requested", "requestId": "p"})));
        assert!(open(&session).is_empty());
        observe("agent_event", &asked(&session, "q", false));
        let mut ended = event(&session, json!({"type": "turn_completed"}));
        ended["subagent"] = json!({"id": "sub"});
        observe("agent_event", &ended);
        assert_eq!(open(&session), ["q"]);
    }

    #[test]
    fn answers_by_position_become_the_questions_own_text() {
        let card = asked("s", "r", false)["payload"].clone();
        let map = keyed(&card, &[
            QuestionAnswer { question: 1, answer: "Two spaces, like the rest".into() },
            QuestionAnswer { question: 2, answer: "lint, test".into() },
        ]).unwrap();
        assert_eq!(map["Tabs or spaces?"], "Two spaces, like the rest");
        assert_eq!(map["Which checks?"], "lint, test");
        assert!(keyed(&card, &[QuestionAnswer { question: 3, answer: "x".into() }]).is_err());
        assert!(keyed(&card, &[QuestionAnswer { question: 0, answer: "x".into() }]).is_err());
        // A closed list refuses an answer outside it.
        assert!(keyed(&card, &[QuestionAnswer { question: 2, answer: "lint, deploy".into() }]).is_err());
        assert!(keyed(&card, &[
            QuestionAnswer { question: 1, answer: "Tabs".into() },
            QuestionAnswer { question: 1, answer: "Spaces".into() },
        ]).is_err());
    }

    #[test]
    fn the_notice_names_the_child_shows_the_questions_and_both_commands() {
        let card = asked("child", "req", false)["payload"].clone();
        let text = notice("child", "Fix login", "req", &card);
        assert!(text.starts_with("Your child session \"Fix login\" (child) is blocked on a question"), "{text}");
        assert!(text.contains("Question 1 [Indent]: Tabs or spaces?\n  - Tabs: One tab\n  - Spaces\n"), "{text}");
        assert!(text.contains("Question 2: Which checks? (several allowed, comma-separated)"), "{text}");
        assert!(text.contains("carbon session answer child req --answer 1="), "{text}");
        assert!(text.contains("carbon session questions child"), "{text}");
        let card = asked("child", "req", true)["payload"].clone();
        assert!(notice("child", "Fix login", "req", &card).contains("is still working"));
    }

    #[test]
    fn a_notice_identity_is_stable_and_fits_the_inbox() {
        assert_eq!(notice_id("s", "r"), notice_id("s", "r"));
        assert_ne!(notice_id("s", "r"), notice_id("s", "r2"));
        let long = notice_id("s", &"r".repeat(400));
        assert!(long.len() <= 256 && long.starts_with(PREFIX));
    }
}
