use super::{
    mapper::Mapper,
    rpc::{RequestId, RpcClient},
    ReaderHandles,
};
use crate::events::{AgentEvent, AgentEventPayload, PermissionBehavior, Question, QuestionOption};
use crate::harness::claude_code::permissions::{
    rpc_request_id, PendingPermissions, PendingRequest, Reply,
};
use anyhow::{bail, ensure, Result};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Request {
    turn_id: String,
    item_id: String,
    questions: Vec<InputQuestion>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct InputQuestion {
    id: String,
    header: String,
    question: String,
    options: Option<Vec<QuestionOption>>,
    #[serde(default)]
    is_other: bool,
    #[serde(default)]
    is_secret: bool,
}

/// Keeps Codex's question ids with the held request until the card is answered.
fn card(
    params: Value,
    rpc_id: RequestId,
    request_id: &str,
) -> Result<(PendingRequest, AgentEventPayload)> {
    let request: Request = serde_json::from_value(params)?;
    ensure!(
        !request.questions.is_empty(),
        "expected at least one question"
    );
    let mut questions = Vec::new();
    let mut question_ids = HashMap::new();
    let mut seen_ids = HashSet::new();
    for q in request.questions {
        ensure!(!q.is_secret, "the question card cannot collect a secret");
        ensure!(seen_ids.insert(q.id.clone()), "duplicate Codex question id");
        let text = unique_title(&q.question, |title| question_ids.contains_key(title));
        question_ids.insert(text.clone(), q.id);
        let options = q.options.unwrap_or_default();
        questions.push(Question {
            header: Some(q.header),
            question: text,
            free_text: options.is_empty() || q.is_other,
            multi_select: false,
            options,
        });
    }
    Ok((
        PendingRequest {
            tool_use_id: request.item_id.clone(),
            tool_name: "request_user_input".into(),
            input: Value::Null,
            options: HashMap::new(),
            reply: Reply::CodexQuestions {
                turn_id: request.turn_id,
                rpc_id,
                question_ids,
            },
        },
        AgentEventPayload::QuestionsAsked {
            reply_as_message: None,
            request_id: request_id.into(),
            tool_use_id: request.item_id,
            questions,
        },
    ))
}

/// The shared form keys by visible text, even when Codex repeats a prompt.
fn unique_title(original: &str, used: impl Fn(&str) -> bool) -> String {
    let mut title = original.to_owned();
    let mut occurrence = 1;
    while used(&title) {
        occurrence += 1;
        title = format!("{original} ({occurrence})");
    }
    title
}

/// Async questions arrive on a completed message and have no RPC id.
pub(super) fn async_card(
    item_id: &str,
    history_id: String,
    input: Vec<super::parser::AsyncQuestion>,
) -> AgentEventPayload {
    let mut titles = HashSet::new();
    let questions = input
        .into_iter()
        .map(|q| {
            let title = unique_title(&q.title, |title| titles.contains(title));
            titles.insert(title.clone());
            Question {
                question: title,
                header: None,
                multi_select: false,
                free_text: true,
                options: q
                    .options
                    .unwrap_or_default()
                    .into_iter()
                    .map(|label| QuestionOption {
                        label,
                        description: None,
                        preview: None,
                    })
                    .collect(),
            }
        })
        .collect();
    AgentEventPayload::QuestionsAsked {
        request_id: history_id,
        tool_use_id: item_id.into(),
        questions,
        reply_as_message: Some(true),
    }
}

/// Register before publishing so another client can answer immediately.
pub(super) fn hold_async(pending: &PendingPermissions, event: &crate::events::AgentEvent) {
    if let AgentEventPayload::QuestionsAsked {
        request_id,
        tool_use_id,
        questions,
        reply_as_message: Some(true),
    } = &event.payload
    {
        pending
            .lock()
            .expect("pending permissions mutex poisoned")
            .insert(
                request_id.clone(),
                PendingRequest {
                    tool_use_id: tool_use_id.clone(),
                    tool_name: "request_user_input_async".into(),
                    input: Value::Null,
                    options: HashMap::new(),
                    reply: Reply::CodexAsyncQuestions {
                        submission: None,
                        titles: questions.iter().map(|q| q.question.clone()).collect(),
                    },
                },
            );
    }
}

/// Async answers use the original question order, including questions the reader skipped.
pub(crate) fn follow_up(
    pending: &PendingPermissions,
    request_id: &str,
    answers: &HashMap<String, String>,
) -> Option<String> {
    let guard = pending.lock().expect("pending permissions mutex poisoned");
    let Reply::CodexAsyncQuestions { titles, .. } = &guard.get(request_id)?.reply else {
        return None;
    };
    Some(
        titles
            .iter()
            .map(|title| {
                let answer = answers
                    .get(title)
                    .map(String::as_str)
                    .unwrap_or("(skipped)");
                format!("Q: {title}\nA: {answer}")
            })
            .collect::<Vec<_>>()
            .join("\n\n"),
    )
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SubmittedAnswer {
    confirmed: std::sync::Arc<std::sync::OnceLock<()>>,
    text: String,
    baseline: Option<String>,
    seq: u64,
    queued: bool,
    skipped: bool,
}

/// A steer is conditional on the still-running turn. A rejected send leaves the card open.
pub(crate) async fn submit_async(
    session: &crate::session::Session,
    thread: &super::Thread,
    request_id: &str,
    text: String,
    skipped: bool,
    app: &crate::sink::Sink,
) -> Result<()> {
    use std::sync::atomic::Ordering::Relaxed;
    let epoch = session.status.lock().await.epoch();
    let active = thread.turn_id.lock().await.clone();
    let baseline = if active.is_none() {
        let item = crate::store::get_session_index_item(&session.id)
            .await?
            .ok_or_else(|| anyhow::anyhow!("session no longer exists"))?;
        crate::git::snapshot_tree(&item.cwd).await
    } else {
        None
    };
    let queued = active.is_some();
    let input = json!([{"type":"text", "text":text}]);
    let (method, mut params) = match active {
        Some(id) => (
            "turn/steer",
            json!({"threadId":thread.id, "expectedTurnId":id, "input":input}),
        ),
        None => (
            "turn/start",
            super::turn_params(&thread.id, &thread.settings.lock().unwrap(), input),
        ),
    };
    params["clientUserMessageId"] = json!(request_id);
    let confirmed = std::sync::Arc::new(std::sync::OnceLock::new());
    let ack = {
        let mut guard = session.pending_permissions.lock().unwrap();
        let Some(Reply::CodexAsyncQuestions { submission, .. }) =
            guard.get_mut(request_id).map(|p| &mut p.reply)
        else {
            bail!("This question was dismissed.");
        };
        let ack = thread
            .client
            .begin_request(method, params, super::rpc::REQUEST_TIMEOUT)?;
        *submission = Some(SubmittedAnswer {
            confirmed: confirmed.clone(),
            text,
            baseline,
            seq: session.seq.fetch_add(1, Relaxed),
            queued,
            skipped,
        });
        ack
    };
    if let Err(error) = ack.await {
        if confirmed.get().is_none() {
            return Err(error);
        }
    }
    if !queued {
        let mut status = session.status.lock().await;
        if status.epoch() == epoch {
            if let Some(next) = status.on_send() {
                crate::session::publish_status(&session.id, next, app).await;
            }
        }
    }
    finish_async(
        &session.pending_permissions,
        request_id,
        &session.id,
        &session.seq,
        app,
    )
    .await
}

/// The RPC ack and native user-message echo confirm the same submission. Only the first publishes it.
pub(super) async fn finish_async(
    pending: &PendingPermissions,
    request_id: &str,
    session_id: &str,
    seq: &std::sync::Arc<std::sync::atomic::AtomicU64>,
    app: &crate::sink::Sink,
) -> Result<()> {
    let (answer, item_id) = {
        let mut guard = pending.lock().unwrap();
        let Some(Reply::CodexAsyncQuestions { submission, .. }) =
            guard.get_mut(request_id).map(|p| &mut p.reply)
        else {
            return Ok(());
        };
        let Some(answer) = submission.take() else {
            return Ok(());
        };
        let _ = answer.confirmed.set(());
        (answer, guard.remove(request_id).unwrap().tool_use_id)
    };
    let harness = crate::harness::Harness::Codex;
    let message = AgentEvent::mint(
        session_id.into(),
        harness,
        answer.seq,
        None,
        None,
        AgentEventPayload::UserMessage {
            text: answer.text,
            baseline: answer.baseline,
            queued: answer.queued,
            from: None,
            cwd: None,
            annotations: Vec::new(),
            images: Vec::new(),
            mcp_servers: Vec::new(),
            issues: Vec::new(),
        },
    );
    app.emit("agent_event", &message)?;
    let decision = crate::session::dialog_decided(
        session_id,
        harness,
        seq,
        request_id,
        item_id,
        answer.skipped,
    );
    app.emit("agent_event", decision)?;
    crate::store::append_session_event(session_id, message).await
}

/// Skipped questions stay absent, and even an answer containing a comma is one choice.
fn answer(question_ids: &HashMap<String, String>, answers: &HashMap<String, String>) -> Value {
    let by_id: HashMap<_, _> = answers
        .iter()
        .filter_map(|(question, value)| {
            Some((question_ids.get(question)?, json!({ "answers": [value] })))
        })
        .collect();
    json!({ "answers": by_id })
}

/// Register before emitting so an immediate answer can find the pending RPC.
pub(super) fn raise(
    handles: &ReaderHandles,
    mapper: &Mapper,
    id: RequestId,
    params: Value,
) -> Result<()> {
    let request_id = rpc_request_id();
    let (pending, payload) = card(params, id, &request_id)?;
    handles
        .pending
        .lock()
        .expect("pending permissions mutex poisoned")
        .insert(request_id, pending);
    handles.app.emit("agent_event", mapper.synthesize(payload))
}

/// Keep a failed reply available for reader cleanup when the Codex writer closes.
pub(crate) fn respond(
    pending: &PendingPermissions,
    client: &RpcClient,
    request_id: &str,
    answers: &HashMap<String, String>,
) -> Result<PendingRequest> {
    let mut guard = pending.lock().expect("pending permissions mutex poisoned");
    let Some(Reply::CodexQuestions {
        rpc_id,
        question_ids,
        ..
    }) = guard.get(request_id).map(|request| &request.reply)
    else {
        bail!("no pending Codex question {request_id}");
    };
    client.respond(rpc_id.clone(), answer(question_ids, answers))?;
    Ok(guard.remove(request_id).expect("just read under this lock"))
}

pub(super) enum End<'a> {
    Resolved(&'a RequestId),
    Turn { id: &'a str, completed: bool },
    Child,
}

impl End<'_> {
    /// Successful turns leave follow-ups answerable. Stopping the main thread dismisses them.
    fn retires(&self, reply: &Reply) -> bool {
        match (self, reply) {
            (Self::Resolved(id), Reply::CodexQuestions { rpc_id, .. }) => *id == rpc_id,
            (Self::Turn { id, .. }, Reply::CodexQuestions { turn_id, .. }) => *id == turn_id,
            (
                Self::Turn {
                    completed: false, ..
                },
                Reply::CodexAsyncQuestions { .. },
            ) => true,
            (Self::Child, Reply::CodexQuestions { .. } | Reply::CodexAsyncQuestions { .. }) => true,
            _ => false,
        }
    }
}

/// Codex can withdraw a pending question before the reader submits the card.
pub(super) fn retire(handles: &ReaderHandles, mapper: &Mapper, end: End) {
    let retired: Vec<_> = handles
        .pending
        .lock()
        .expect("pending permissions mutex poisoned")
        .extract_if(|_, pending| end.retires(&pending.reply))
        .collect();
    for (request_id, pending) in retired {
        let payload = AgentEventPayload::PermissionDecided {
            request_id,
            tool_use_id: pending.tool_use_id,
            behavior: PermissionBehavior::Deny,
            label: "Dismissed".into(),
            automatic: true,
        };
        let _ = handles.app.emit("agent_event", mapper.synthesize(payload));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn choices_custom_answers_and_skips_use_codex_ids() {
        let params = json!({"turnId":"turn-1","itemId":"call-1","questions":[
            {"id":"indent","header":"Indentation","question":"Which style?","isOther":true,
             "options":[{"label":"Tabs","description":"Use tabs"}]},
            {"id":"layout","header":"Layout","question":"Which style?","options":null},
            {"id":"color","header":"Palette","question":"Which color?",
             "options":[{"label":"Blue","description":"Cool"}]}
        ]});
        let (pending, event) = card(params, 0.into(), "card-1").unwrap();
        let AgentEventPayload::QuestionsAsked { questions, .. } = event else {
            panic!()
        };
        assert_eq!(questions[0].options[0].label, "Tabs");
        assert!(questions[0].free_text && questions[1].free_text);
        assert!(!questions[2].free_text);
        let Reply::CodexQuestions { question_ids, .. } = pending.reply else {
            panic!()
        };
        let answers = HashMap::from([
            (questions[0].question.clone(), "Tabs".into()),
            (questions[1].question.clone(), "Wide, then narrow".into()),
        ]);
        assert_eq!(
            answer(&question_ids, &answers),
            json!({"answers":{
                "indent":{"answers":["Tabs"]}, "layout":{"answers":["Wide, then narrow"]}
            }})
        );
        assert_eq!(
            answer(&question_ids, &HashMap::new()),
            json!({"answers":{}})
        );
    }

    #[test]
    fn an_interrupted_turn_retires_only_its_unanswered_questions() {
        let (outbound, mut replies) = tokio::sync::mpsc::unbounded_channel();
        let (events_tx, mut events) = tokio::sync::mpsc::unbounded_channel();
        let handles = ReaderHandles {
            session_id: "session".into(),
            session_cwd: "/tmp".into(),
            client: super::super::rpc::RpcClient::over(outbound),
            pending: Default::default(),
            app: crate::sink::Sink::new(move |_, event| events_tx.send(event).unwrap()),
        };
        let mapper = Mapper::new(handles.session_id.clone(), Default::default());
        let mut cards = Vec::new();
        for (id, turn) in [(0, "first"), (1, "second")] {
            let params = json!({"turnId":turn, "itemId":turn, "questions":[
                {"id":"style","header":"Style","question":"Which style?"}
            ]});
            raise(&handles, &mapper, id.into(), params).unwrap();
            cards.push(events.try_recv().unwrap()["payload"]["requestId"].clone());
        }
        retire(
            &handles,
            &mapper,
            End::Turn {
                id: "first",
                completed: false,
            },
        );
        let decision = events.try_recv().unwrap();
        assert_eq!(decision["payload"]["requestId"], cards[0]);
        assert_eq!(decision["payload"]["automatic"], true);
        retire(&handles, &mapper, End::Resolved(&0.into()));
        assert!(events.try_recv().is_err());
        assert!(handles
            .pending
            .lock()
            .unwrap()
            .contains_key(cards[1].as_str().unwrap()));
        assert!(replies.try_recv().is_err());
    }

    #[test]
    fn async_answers_survive_completion_and_keep_the_order_of_the_form() {
        let pending = PendingPermissions::default();
        let mapper = Mapper::new("session".into(), Default::default());
        let questions = serde_json::from_value(json!([
            {"title":"Which shot?"}, {"title":"Which shot?"}, {"title":"When?"}
        ]))
        .unwrap();
        let event = mapper.synthesize(async_card("item", rpc_request_id(), questions));
        hold_async(&pending, &event);
        let AgentEventPayload::QuestionsAsked { request_id, .. } = &event.payload else {
            panic!()
        };
        let answers = HashMap::from([
            ("When?".into(), "00:13, exactly".into()),
            ("Which shot? (2)".into(), "Yellow".into()),
        ]);
        assert_eq!(follow_up(&pending, request_id, &answers).unwrap(),
            "Q: Which shot?\nA: (skipped)\n\nQ: Which shot? (2)\nA: Yellow\n\nQ: When?\nA: 00:13, exactly");
        let guard = pending.lock().unwrap();
        let reply = &guard[request_id].reply;
        assert!(!End::Turn {
            id: "",
            completed: true
        }
        .retires(reply));
        assert!(End::Turn {
            id: "later-turn",
            completed: false
        }
        .retires(reply));
        assert!(End::Child.retires(reply));
    }

    #[tokio::test]
    async fn a_closed_writer_leaves_the_captured_question_for_cleanup() {
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let client = RpcClient::over(tx);
        let (events_tx, mut events) = tokio::sync::mpsc::unbounded_channel();
        let handles = ReaderHandles {
            session_id: "session".into(),
            session_cwd: "/tmp".into(),
            client,
            pending: Default::default(),
            app: crate::sink::Sink::new(move |_, event| events_tx.send(event).unwrap()),
        };
        let mapper = Mapper::new(handles.session_id.clone(), Default::default());
        let capture = include_str!("fixtures/request_user_input.json");
        for writer_closed in [false, true] {
            let super::super::rpc::Incoming::Request { id, method, params } =
                handles.client.accept(capture).await
            else {
                panic!("expected a request")
            };
            assert_eq!(method, "item/tool/requestUserInput");
            raise(&handles, &mapper, id, params).unwrap();
            let ask = events.try_recv().unwrap();
            let card = &ask["payload"];
            let request_id = card["requestId"].as_str().unwrap();
            let question = &card["questions"][0];
            assert_eq!(question["options"][1]["label"], "Spaces");
            let answers = HashMap::from([(
                question["question"].as_str().unwrap().into(),
                "Spaces".into(),
            )]);
            if writer_closed {
                rx.close();
                assert!(respond(&handles.pending, &handles.client, request_id, &answers).is_err());
                retire(&handles, &mapper, End::Child);
                let dismissed = events.try_recv().unwrap();
                assert_eq!(dismissed["payload"]["requestId"], request_id);
                assert_eq!(dismissed["payload"]["automatic"], true);
            } else {
                respond(&handles.pending, &handles.client, request_id, &answers).unwrap();
                let crate::harness::rpc::Outbound::Line(reply) = rx.try_recv().unwrap() else {
                    panic!("expected a reply")
                };
                assert_eq!(
                    serde_json::from_str::<Value>(&reply).unwrap(),
                    json!({
                        "jsonrpc":"2.0", "id":0, "result":{"answers":{"indentation":{"answers":["Spaces"]}}}
                    })
                );
            }
            assert!(handles.pending.lock().unwrap().is_empty());
        }
    }

    #[test]
    fn secret_input_never_opens_a_plain_text_card() {
        let params = json!({"turnId":"turn-1","itemId":"call-1","questions":[
            {"id":"key","header":"Key","question":"Secret?","isSecret":true}
        ]});
        assert!(card(params, 0.into(), "card-1").is_err());
    }
}
