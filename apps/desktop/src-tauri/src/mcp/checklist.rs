use std::sync::{
    atomic::{AtomicU64, Ordering},
    Arc, OnceLock,
};

use anyhow::Result;
use axum::{
    extract::{DefaultBodyLimit, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::post,
    Json, Router,
};
use serde_json::{json, Value};
use tokio::{net::TcpListener, sync::Mutex, task::JoinHandle};

use crate::{
    events::{AgentEvent, AgentEventPayload, ChecklistItem},
    harness::Harness,
    sink::Sink,
};

const INSTRUCTIONS: &str = "For multi-step work, call update_checklist with the complete list when you start, and again whenever a step starts, finishes, or changes. Skip checklists for simple replies.";
const TOOL: &str = "update_checklist";

struct Reporter {
    session: String,
    harness: Harness,
    seq: Arc<AtomicU64>,
    sink: Sink,
}

type Destination = Arc<OnceLock<Mutex<Reporter>>>;

pub(super) struct ChecklistServer {
    pub url: String,
    destination: Destination,
    listener: JoinHandle<()>,
}

impl ChecklistServer {
    /// Scope the tool to this child even when its ACP tool events omit arguments.
    pub async fn start() -> Result<Self> {
        let listener = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0)).await?;
        let path = format!("/mcp/{}/checklist", uuid::Uuid::new_v4());
        let url = format!("http://{}{path}", listener.local_addr()?);
        let destination = Destination::default();
        let app = Router::new()
            .route(&path, post(handle))
            .layer(DefaultBodyLimit::max(256 * 1024))
            .with_state(destination.clone());
        let listener = tokio::spawn(async move {
            if let Err(error) = axum::serve(listener, app).await {
                eprintln!("[checklist] {error}");
            }
        });
        Ok(Self {
            url,
            destination,
            listener,
        })
    }

    /// Use the same sequence counter as the harness before its first prompt.
    pub fn attach(&self, session: &str, harness: Harness, seq: Arc<AtomicU64>, sink: Sink) {
        let _ = self.destination.set(Mutex::new(Reporter {
            session: session.into(),
            harness,
            seq,
            sink,
        }));
    }
}

impl Drop for ChecklistServer {
    fn drop(&mut self) {
        self.listener.abort();
    }
}

async fn handle(
    State(destination): State<Destination>,
    headers: HeaderMap,
    Json(message): Json<Value>,
) -> Response {
    if headers.contains_key("origin") {
        return StatusCode::FORBIDDEN.into_response();
    }
    let Some(id) = message.get("id") else {
        return StatusCode::ACCEPTED.into_response();
    };
    let args = &message["params"];
    let result = match message["method"].as_str() {
        Some("initialize") => json!({
            "protocolVersion":args["protocolVersion"], "capabilities":{"tools":{}},
            "serverInfo":{"name":"Carbon checklist","version":"1"}, "instructions":INSTRUCTIONS
        }),
        Some("tools/list") => json!({"tools":[{
            "name": TOOL, "description": INSTRUCTIONS,
            "inputSchema":{"type":"object","required":["todos"],"properties":{
                "todos":{"type":"array","items":{"type":"object","required":["content","status"],
                    "properties":{"content":{"type":"string","minLength":1},"status":{"type":"string","enum":["pending","in_progress","completed"]}}}}
            }}
        }]}),
        Some("tools/call") if args["name"] == TOOL => {
            match publish(&destination, &args["arguments"]["todos"]).await {
                Ok(result) => result,
                Err(status) => return status.into_response(),
            }
        }
        Some("ping") => json!({}),
        _ => return Json(json!({"jsonrpc":"2.0","id":id,"error":{"code":-32601,"message":"Unknown checklist request"}})).into_response(),
    };
    Json(json!({"jsonrpc":"2.0","id":id,"result":result})).into_response()
}

async fn publish(destination: &Destination, rows: &Value) -> Result<Value, StatusCode> {
    let valid = rows.as_array().is_some_and(|items| {
        items.iter().all(|row| {
            row["content"]
                .as_str()
                .is_some_and(|s| !s.trim().is_empty())
                && matches!(
                    row["status"].as_str(),
                    Some("pending" | "in_progress" | "completed")
                )
        })
    });
    if !valid {
        return Ok(
            json!({"isError":true,"content":[{"type":"text","text":"Each task needs a description and a valid status."}]}),
        );
    }
    let todos: Vec<ChecklistItem> =
        serde_json::from_value(rows.clone()).map_err(|_| StatusCode::BAD_REQUEST)?;
    let reporter = destination
        .get()
        .ok_or(StatusCode::SERVICE_UNAVAILABLE)?
        .lock()
        .await;
    let event = AgentEvent::mint(
        reporter.session.clone(),
        reporter.harness,
        reporter.seq.fetch_add(1, Ordering::Relaxed),
        None,
        None,
        AgentEventPayload::TaskListUpdated { todos },
    );
    crate::store::append_session_event(&reporter.session, event.clone())
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    reporter
        .sink
        .emit("agent_event", &event)
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    Ok(json!({"content":[{"type":"text","text":"Checklist updated."}]}))
}
