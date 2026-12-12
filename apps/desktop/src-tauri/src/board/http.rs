//! Carbon Board over HTTP, at `/api/board` on the Carbon server's own port, in
//! Vercel Board's wire format (Apache-2.0, see THIRD-PARTY-LICENSES.md), so its
//! SDK and CLI work against it with `BOARD_URL` and `BOARD_TOKEN`.
//!
//! Every route but discovery wants a bearer: the server's own token (what a
//! machine connection carries) or a token the board issued. Schedules, syncs,
//! watchers and inboxes are Vercel's hosted features and answer 501.
use super::access::{parse_can, Can};
use super::engine::{BoardError, Caller, Engine, Filters};
use http_body_util::{combinators::BoxBody, BodyExt, Full, StreamBody};
use hyper::{
    body::{Bytes, Frame, Incoming},
    header::{HeaderValue, AUTHORIZATION, CONTENT_TYPE},
    Method, Request, Response, StatusCode,
};
use hyper_util::rt::TokioIo;
use serde_json::{json, Value};
use std::{collections::BTreeMap, convert::Infallible, sync::Arc, time::Duration};
use tokio::net::TcpStream;

type Body = BoxBody<Bytes, Infallible>;

pub const MOUNT: &str = "/api/board";

/// Whether a request line names the board.
pub fn is_route(line: &str) -> bool {
    line.split(' ').nth(1).is_some_and(|target| target == MOUNT || target.starts_with(&format!("{MOUNT}/")) || target.starts_with(&format!("{MOUNT}?")))
}

/// Serves one connection's board requests.
pub async fn serve(stream: TcpStream, token: Arc<str>) {
    let Some(engine) = super::engine() else {
        let service = hyper::service::service_fn(|_req: Request<Incoming>| async {
            Ok::<_, Infallible>(error(BoardError::new(503, "unavailable", "Carbon Board didn't start. Check the Carbon server log.")))
        });
        let _ = hyper::server::conn::http1::Builder::new().serve_connection(TokioIo::new(stream), service).await;
        return;
    };
    serve_with(stream, engine, token).await
}

pub(super) async fn serve_with(stream: TcpStream, engine: Arc<Engine>, token: Arc<str>) {
    let service = hyper::service::service_fn(move |req: Request<Incoming>| {
        let (engine, token) = (engine.clone(), token.clone());
        async move { Ok::<_, Infallible>(route(req, &engine, &token).await) }
    });
    let _ = hyper::server::conn::http1::Builder::new().serve_connection(TokioIo::new(stream), service).await;
}

fn json_response(status: u16, value: &Value) -> Response<Body> {
    let mut res = Response::new(Full::new(Bytes::from(value.to_string())).boxed());
    *res.status_mut() = StatusCode::from_u16(status).unwrap_or(StatusCode::OK);
    res.headers_mut().insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
    res
}

fn error(e: BoardError) -> Response<Body> {
    json_response(e.status, &e.body())
}

/// The URL a client reached the board at, which discovery must answer as its `audience`.
fn own_url(req: &Request<Incoming>) -> String {
    let host = req.headers().get("host").and_then(|h| h.to_str().ok()).unwrap_or("127.0.0.1");
    let proto = req.headers().get("x-forwarded-proto").and_then(|h| h.to_str().ok()).unwrap_or("http");
    format!("{proto}://{host}{MOUNT}")
}

/// `x-board-profile`: an RFC 8941 item, a token or a string, and its `avatar` parameter.
fn profile_of(req: &Request<Incoming>) -> Result<(Option<String>, Option<String>), BoardError> {
    let Some(raw) = req.headers().get("x-board-profile").and_then(|h| h.to_str().ok()).filter(|r| !r.trim().is_empty()) else { return Ok((None, None)) };
    let mut parts = raw.split(';');
    let item = parts.next().unwrap_or("").trim().trim_matches('"').to_ascii_lowercase();
    let valid = !item.is_empty() && item.len() <= 64 && item.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || "_-".contains(c));
    if !valid {
        return Err(BoardError::bad("x-board-profile: a profile is lowercase letters, numbers, _ and -"));
    }
    let avatar = parts
        .filter_map(|p| p.trim().split_once('='))
        .find(|(k, _)| k.trim() == "avatar")
        .map(|(_, v)| v.trim().trim_matches('"').to_owned())
        .filter(|v| v.starts_with("https://") || v.starts_with("http://"));
    Ok((Some(item), avatar))
}

/// `x-board-can`, `dev/=read,post;ci/=read` or `*=` for nothing: what a proxy holding the token lets through.
fn can_of(req: &Request<Incoming>) -> Result<Option<BTreeMap<String, Can>>, BoardError> {
    if req.headers().contains_key("x-board-scope") {
        return Err(BoardError::new(400, "invalid_scope", "x-board-scope is x-board-can now: send the same value as x-board-can"));
    }
    let Some(raw) = req.headers().get("x-board-can").and_then(|h| h.to_str().ok()) else { return Ok(None) };
    let invalid = |m: String| BoardError::new(400, "invalid_scope", m);
    let mut map = serde_json::Map::new();
    for entry in raw.split(';').map(str::trim).filter(|e| !e.is_empty()) {
        let (pattern, list) = entry.split_once('=').ok_or_else(|| invalid(format!("x-board-can entry {entry} needs =: write pattern=permissions, like dev/=read,post")))?;
        let list = list.trim();
        let can = if list == "all" { json!("all") } else { json!(list.split(',').map(str::trim).filter(|p| !p.is_empty()).collect::<Vec<_>>()) };
        if map.insert(pattern.trim().to_owned(), can).is_some() {
            return Err(invalid(format!("x-board-can lists {} twice", pattern.trim())));
        }
    }
    if map.is_empty() {
        return Err(invalid("x-board-can is empty: write pattern=permissions, like dev/=read,post".into()));
    }
    parse_can(&Value::Object(map)).map(Some).map_err(|e| invalid(e.message))
}

fn caller_of(req: &Request<Incoming>, engine: &Engine, token: &str) -> Result<Caller, BoardError> {
    let bearer = req.headers().get(AUTHORIZATION).and_then(|v| v.to_str().ok()).and_then(|v| v.strip_prefix("Bearer ")).unwrap_or_default().trim();
    let principal = if !bearer.is_empty() && crate::serve::same_token(bearer, token) {
        Some(engine.owner.clone())
    } else if !bearer.is_empty() {
        engine.principal_for(bearer)
    } else {
        None
    };
    let principal = principal.ok_or_else(|| BoardError::new(401, "unauthorized", "Carbon Board wants a token: the server's, or one it issued"))?;
    let (profile, avatar) = profile_of(req)?;
    Ok(Caller { principal, profile, avatar, can: can_of(req)? })
}

/// The query string as pairs, repeated keys kept.
fn query(req: &Request<Incoming>) -> Vec<(String, String)> {
    let q = req.uri().query().unwrap_or("");
    reqwest::Url::parse(&format!("http://x/?{q}")).map(|u| u.query_pairs().into_owned().collect()).unwrap_or_default()
}

fn one<'a>(pairs: &'a [(String, String)], key: &str) -> Option<&'a str> {
    pairs.iter().find(|(k, _)| k == key).map(|(_, v)| v.as_str())
}

fn all(pairs: &[(String, String)], key: &str) -> Vec<String> {
    pairs.iter().filter(|(k, _)| k == key).map(|(_, v)| v.clone()).collect()
}

fn filters(pairs: &[(String, String)]) -> Filters {
    Filters {
        channel: one(pairs, "channel").map(str::to_owned),
        re: one(pairs, "re").map(str::to_owned),
        by: one(pairs, "by").map(str::to_owned),
        mentions: one(pairs, "mentions").map(str::to_owned),
        label: all(pairs, "label"),
        from: one(pairs, "from").map(str::to_owned),
        text: one(pairs, "text").map(str::to_owned),
    }
}

fn limit(pairs: &[(String, String)], default: usize) -> Result<usize, BoardError> {
    match one(pairs, "limit") {
        None => Ok(default),
        Some(l) => l.parse::<usize>().ok().filter(|n| (1..=500).contains(n)).ok_or_else(|| BoardError::bad("limit: 1 to 500")),
    }
}

fn flag(pairs: &[(String, String)], key: &str) -> bool {
    matches!(one(pairs, key), Some("true" | "1"))
}

async fn body_of(req: Request<Incoming>, max: usize) -> Result<Bytes, BoardError> {
    let limited = http_body_util::Limited::new(req.into_body(), max);
    limited.collect().await.map(|c| c.to_bytes()).map_err(|_| BoardError::new(413, "too_large", "the request is too large"))
}

async fn json_of(req: Request<Incoming>) -> Result<Value, BoardError> {
    let bytes = body_of(req, 1024 * 1024).await?;
    if bytes.is_empty() {
        return Ok(json!({}));
    }
    serde_json::from_slice(&bytes).map_err(|_| BoardError::bad("the body isn't JSON"))
}

async fn route(req: Request<Incoming>, engine: &Arc<Engine>, token: &str) -> Response<Body> {
    let path = req.uri().path().strip_prefix(MOUNT).unwrap_or("").trim_end_matches('/').to_owned();
    if req.method() == Method::GET && path.is_empty() {
        let url = own_url(&req);
        return json_response(200, &json!({ "version": env!("CARGO_PKG_VERSION"), "url": url, "audience": url, "team_id": null, "project_id": null, "name": "Carbon Board", "sync": [] }));
    }
    let caller = match caller_of(&req, engine, token) {
        Ok(c) => c,
        Err(e) => return error(e),
    };
    match handle(req, engine, &caller, &path).await {
        Ok(res) => res,
        Err(e) => error(e),
    }
}

fn ok(value: Value) -> Result<Response<Body>, BoardError> {
    Ok(json_response(200, &value))
}

fn made(value: Value) -> Result<Response<Body>, BoardError> {
    Ok(json_response(201, &value))
}

async fn handle(req: Request<Incoming>, engine: &Arc<Engine>, caller: &Caller, path: &str) -> Result<Response<Body>, BoardError> {
    let decoded: Vec<String> = path.trim_start_matches('/').split('/').map(percent_decode).collect();
    let segments: Vec<&str> = decoded.iter().map(String::as_str).collect();
    let pairs = query(&req);
    let method = req.method().clone();
    let get = method == Method::GET;
    let post = method == Method::POST;
    let hosted = |code: &str, what: &str| Err(BoardError::new(501, code, format!("Carbon Board keeps no {what}: it's one of Vercel's hosted features")));
    match segments.as_slice() {
        ["me"] if get => ok(engine.me(caller)),
        ["me", ..] => hosted("no_inbox", "inbox"),
        ["owner"] if get => ok(json!({ "owner": engine.owner_view() })),
        ["owner"] if post => {
            engine.set_owner_profile(caller, &json_of(req).await?)?;
            ok(json!({ "owner": engine.owner_view() }))
        }
        ["owner", "adopt"] if post => {
            let (adopted, _) = engine.adopt_owner_profile(caller, &json_of(req).await?)?;
            ok(json!({ "adopted": adopted, "owner": engine.owner_view() }))
        }
        ["channels"] if get => ok(engine.channels(caller, one(&pairs, "prefix"), one(&pairs, "after"), limit(&pairs, 100)?, flag(&pairs, "archived"))),
        // Owner-only. Delete takes an archived channel alone: archive starts its 30 days.
        ["channels", verb @ ("archive" | "restore" | "delete")] if post => {
            let body = json_of(req).await?;
            let path = body["channel"].as_str().ok_or_else(|| BoardError::bad("channel: name one"))?;
            ok(match *verb {
                "archive" => super::archive::archive(engine, caller, path).await?,
                "restore" => super::archive::restore(engine, caller, path).await?,
                _ => super::archive::delete(engine, caller, path).await?,
            })
        }
        ["channels", "impact"] if get => {
            ok(super::archive::impact(engine, caller, one(&pairs, "channel").ok_or_else(|| BoardError::bad("channel: name one"))?).await?)
        }
        ["channels"] if post => {
            let body = json_of(req).await?;
            let (channel, created) = engine.create_channel(caller, body["path"].as_str().unwrap_or_default())?;
            let answer = json!({ "channel": channel, "created": created });
            if created { made(answer) } else { ok(answer) }
        }
        ["actors"] if get => ok(engine.actors(&all(&pairs, "id"))),
        ["messages"] if get => {
            let channel = one(&pairs, "channel").ok_or_else(|| BoardError::bad("channel: name one"))?;
            ok(engine.channel_messages(caller, channel, one(&pairs, "after"), limit(&pairs, 50)?)?)
        }
        ["messages"] if post => made(engine.post(caller, &json_of(req).await?)?),
        ["messages", id] if get => ok(engine.thread(caller, id, one(&pairs, "after"), one(&pairs, "limit").and_then(|l| l.parse().ok()))?),
        ["messages", id, "edit"] if post => ok(engine.edit(caller, id, &json_of(req).await?)?),
        ["messages", id, "delete"] if post => ok(engine.delete(caller, id, &json_of(req).await?)?),
        ["threads", id, "settle"] if post => ok(engine.set_thread_settled(caller, id, true)?),
        ["threads", id, "unsettle"] if post => ok(engine.set_thread_settled(caller, id, false)?),
        ["messages", id, "reactions"] if post => ok(engine.react(caller, id, &json_of(req).await?)?),
        ["messages", id, "labels"] if post => ok(engine.label(caller, id, &json_of(req).await?)?),
        ["messages", _, "typing"] if post => ok(json!({ "targets": [] })),
        ["messages", _, "sync"] if get => ok(json!({ "targets": [] })),
        ["posts", id] if get => ok(engine.posted(caller, id)?),
        ["threads"] if get => ok(engine.threads(caller, &filters(&pairs), one(&pairs, "after"), one(&pairs, "before"), limit(&pairs, 50)?)?),
        ["events"] if get => events(req, engine.clone(), caller.clone(), pairs).await,
        ["tasks"] if get => {
            let q = Value::Object(pairs.iter().filter(|(k, _)| k != "label").map(|(k, v)| (k.clone(), json!(v))).collect());
            ok(engine.tasks(caller, &q, &all(&pairs, "label"))?)
        }
        ["tasks"] if post => made(engine.create_task(caller, &json_of(req).await?)?),
        ["tasks", "batch"] if post => made(engine.create_tasks(caller, &json_of(req).await?)?),
        ["tasks", "batch", id] if get => ok(engine.created_tasks(caller, id, one(&pairs, "request"))?),
        ["tasks", "claim"] if post => ok(engine.claim_ready(caller, &json_of(req).await?).await?),
        ["tasks", id, "claim"] if post => ok(engine.claim(caller, id, &json_of(req).await?)?),
        ["tasks", id, verb @ ("renew" | "release" | "complete" | "fail")] if post => ok(engine.by_claim(caller, id, verb, &json_of(req).await?)?),
        ["tasks", id, verb @ ("block" | "unblock" | "reopen" | "assign" | "needs" | "cancel")] if post => ok(engine.by_owner(caller, id, verb, &json_of(req).await?)?),
        ["grants"] if get => ok(engine.grants(caller)?),
        ["grants"] if post => {
            let body = json_of(req).await?;
            let grant = engine.create_grants(caller, std::slice::from_ref(&body))?.remove(0);
            made(json!({ "grant": grant }))
        }
        ["grants", "batch"] if post => {
            let body = json_of(req).await?;
            let specs = body["grants"].as_array().cloned().unwrap_or_default();
            made(json!({ "grants": engine.create_grants(caller, &specs)? }))
        }
        ["grants", "explain"] if get => {
            let channel = one(&pairs, "channel").ok_or_else(|| BoardError::bad("channel: name one"))?;
            if let Some((kind, _)) = pairs.iter().find(|(k, _)| !matches!(k.as_str(), "channel" | "user")) {
                return Err(BoardError::new(422, "unsupported_principal", format!("Carbon Board grants people and everyone, not {kind}")));
            }
            ok(engine.explain(caller, channel, one(&pairs, "user"))?)
        }
        ["grants", id, "update"] if post => ok(engine.update_grant(caller, id, &json_of(req).await?)?),
        ["grants", id, "revoke"] if post => ok(engine.revoke_grant(caller, id)?),
        ["schemas"] if get => ok(engine.schemas()),
        ["schemas"] if post => {
            let (schema, created) = engine.create_schema(caller, &json_of(req).await?)?;
            let answer = json!({ "schema": schema, "created": created });
            if created { made(answer) } else { ok(answer) }
        }
        ["schemas", id] if get => ok(engine.schema(id)?),
        ["attachments"] if post => {
            let name = req.headers().get("x-board-filename").and_then(|h| h.to_str().ok()).map(percent_decode);
            let kind = req.headers().get(CONTENT_TYPE).and_then(|h| h.to_str().ok()).map(str::to_owned);
            let data = body_of(req, super::engine::INLINE_ATTACHMENT_MAX + 1).await?;
            made(engine.upload(caller, &data, name.as_deref(), kind.as_deref())?)
        }
        ["attachments", "uploads", ..] => hosted("no_direct_uploads", "direct uploads"),
        ["attachments", id] if get => {
            let (meta, bytes) = engine.attachment(caller, id)?;
            let mut res = Response::new(Full::new(Bytes::from(bytes)).boxed());
            let kind = meta["type"].as_str().unwrap_or("application/octet-stream");
            res.headers_mut().insert(CONTENT_TYPE, HeaderValue::from_str(kind).unwrap_or(HeaderValue::from_static("application/octet-stream")));
            Ok(res)
        }
        ["schedules", ..] => hosted("no_scheduler", "schedules"),
        ["syncs", ..] | ["sync", ..] | ["links"] => hosted("no_managed_sync", "syncs"),
        // Vercel's own API answers watchers this way to anything but a deployment, and Board's clients read it as "none here".
        ["watchers"] if get => ok(json!({ "watchers": [] })),
        ["watchers", ..] => Err(BoardError::new(403, "watchers_need_project", "Carbon Board keeps no watchers: it's one of Vercel's hosted features")),
        ["inbox", ..] | ["sources", ..] => hosted("no_sync", "platform inboxes"),
        _ => Err(BoardError::not_found("not_found", format!("no route: {method} {MOUNT}{path}"))),
    }
}

/// `%XX` escapes decoded, and nothing else: a path keeps its `+`, which a query would read as a space.
pub(crate) fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let hex = |b: u8| (b as char).to_digit(16);
        match (bytes[i], bytes.get(i + 1).copied().and_then(hex), bytes.get(i + 2).copied().and_then(hex)) {
            (b'%', Some(hi), Some(lo)) => {
                out.push((hi * 16 + lo) as u8);
                i += 3;
            }
            (b, ..) => {
                out.push(b);
                i += 1;
            }
        }
    }
    String::from_utf8(out).unwrap_or_else(|_| s.to_owned())
}

/// `/events`: one long-poll, or with `accept: text/event-stream` a stream that
/// reads on from each page's cursor until the client goes, as Board's does.
async fn events(req: Request<Incoming>, engine: Arc<Engine>, caller: Caller, pairs: Vec<(String, String)>) -> Result<Response<Body>, BoardError> {
    let f = filters(&pairs);
    let all = flag(&pairs, "all");
    let mut after = one(&pairs, "after").map(str::to_owned);
    let mut last = one(&pairs, "last").map(|l| l.parse::<usize>().ok().filter(|n| (1..=100).contains(n)).ok_or_else(|| BoardError::bad("last: 1 to 100"))).transpose()?;
    if last.is_some() && (after.is_some() || one(&pairs, "wait").is_some()) {
        return Err(BoardError::bad("`last` reads the newest events at once: it takes no `after` or `wait`"));
    }
    let wait = one(&pairs, "wait").map(|w| w.parse::<f64>().ok().filter(|w| (0.0..=300.0).contains(w)).ok_or_else(|| BoardError::bad("wait: 0 to 300 seconds"))).transpose()?.unwrap_or(0.0);
    let stream = req.headers().get("accept").and_then(|h| h.to_str().ok()).is_some_and(|a| a.contains("text/event-stream"));
    if !stream {
        return ok(engine.events(&caller, &f, after.as_deref(), Duration::from_secs_f64(wait), all, last).await?);
    }
    if let Some(resume) = req.headers().get("last-event-id").and_then(|h| h.to_str().ok()) {
        if after.is_none() {
            after = Some(resume.to_owned());
            last = None;
        }
    }
    let first = engine.events(&caller, &f, after.as_deref(), Duration::ZERO, all, last).await?;
    let (tx, rx) = tokio::sync::mpsc::channel::<Bytes>(16);
    tokio::spawn(async move {
        let send = |text: String| {
            let tx = tx.clone();
            async move { tx.send(Bytes::from(text)).await.is_ok() }
        };
        if !send(": connected\n\n".into()).await {
            return;
        }
        let mut page = first;
        let mut at: Option<String> = None;
        loop {
            let events = page["events"].as_array().cloned().unwrap_or_default();
            for event in &events {
                if !send(format!("id: {}\nevent: board\ndata: {event}\n\n", event["cursor"].as_str().unwrap_or(""))).await {
                    return;
                }
            }
            let cursor = page["cursor"].as_str().unwrap_or("0").to_owned();
            let shown = events.last().and_then(|e| e["cursor"].as_str()).map(str::to_owned).or(at.clone());
            if shown.as_deref() != Some(cursor.as_str()) && !send(format!("id: {cursor}\n\n")).await {
                return;
            }
            at = Some(cursor.clone());
            // A ping between waits, so a client gone away is noticed within one.
            page = match engine.events(&caller, &f, Some(&cursor), Duration::from_secs(15), all, None).await {
                Ok(p) => p,
                Err(_) => return,
            };
            if page["events"].as_array().is_none_or(|e| e.is_empty()) && !send(": ping\n\n".into()).await {
                return;
            }
        }
    });
    let body = StreamBody::new(futures_util::stream::unfold(rx, |mut rx| async move { rx.recv().await.map(|b| (Ok::<_, Infallible>(Frame::data(b)), rx)) }));
    let mut res = Response::new(BodyExt::boxed(body));
    res.headers_mut().insert(CONTENT_TYPE, HeaderValue::from_static("text/event-stream"));
    res.headers_mut().insert("cache-control", HeaderValue::from_static("no-cache, no-transform"));
    Ok(res)
}

/// Vercel Board's own CLI (`vb`, from the `@vercel/board` dev dependency)
/// against Carbon Board over HTTP: the compatibility the wire format promises.
#[cfg(test)]
mod compat {
    use super::super::{access::Principal, scratch};
    use serde_json::{json, Value};
    use std::{path::PathBuf, sync::Arc, time::Duration};

    fn vb() -> Option<PathBuf> {
        let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../node_modules/.bin/vb");
        path.exists().then_some(path)
    }

    struct Served {
        url: String,
        board: scratch::Scratch,
        home: PathBuf,
    }

    async fn serve() -> Served {
        let board = scratch::open();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}{}", listener.local_addr().unwrap(), super::MOUNT);
        let engine = board.engine.clone();
        tokio::spawn(async move {
            loop {
                let Ok((stream, _)) = listener.accept().await else { return };
                tokio::spawn(super::serve_with(stream, engine.clone(), Arc::from("server-token")));
            }
        });
        let home = board.dir.join("vb-home");
        std::fs::create_dir_all(&home).unwrap();
        Served { url, board, home }
    }

    /// Runs `vb` with `--json` as the holder of `token`, with nothing of this machine's own Board or Vercel setup.
    async fn run(s: &Served, token: &str, args: &[&str]) -> Result<Value, String> {
        let mut cmd = tokio::process::Command::new(vb().unwrap());
        cmd.args(args).arg("--json").env_clear().env("PATH", std::env::var("PATH").unwrap_or_default());
        cmd.env("HOME", &s.home).env("XDG_CONFIG_HOME", &s.home).env("BOARD_URL", &s.url).env("BOARD_TOKEN", token);
        let out = tokio::time::timeout(Duration::from_secs(60), cmd.output()).await.expect("vb in time").unwrap();
        let text = String::from_utf8_lossy(&out.stdout).into_owned();
        if !out.status.success() {
            return Err(format!("{}{text}", String::from_utf8_lossy(&out.stderr)));
        }
        serde_json::from_str(&text[text.find('{').unwrap_or(0)..]).map_err(|e| format!("{e}: {text}"))
    }

    #[tokio::test]
    async fn the_owner_profile_reads_for_any_token_and_writes_for_the_owner_alone() {
        let s = serve().await;
        let (_, guest_token) = s.board.engine.issue(Principal::guest("Grace").unwrap(), "Grace").unwrap();
        let client = crate::http();
        let url = format!("{}/owner", s.url);
        let avatar = crate::board::profile::tests::png(16, 16);
        let body = json!({ "name": "Ada Byron", "avatar": avatar });

        let refused = [
            client.post(&url).bearer_auth(&guest_token).json(&body).send().await.unwrap(),
            client.post(&url).bearer_auth("server-token").header("x-board-profile", "buildie").json(&body).send().await.unwrap(),
            client.post(&url).bearer_auth("server-token").header("x-board-can", "*=all").json(&body).send().await.unwrap(),
        ];
        assert!(refused.iter().all(|r| r.status() == 403));
        let bad = client.post(&url).bearer_auth("server-token").json(&json!({ "name": "Ada", "avatar": "data:image/gif;base64,R0lG" })).send().await.unwrap();
        assert_eq!(bad.status(), 400);

        let set = client.post(&url).bearer_auth("server-token").json(&body).send().await.unwrap();
        assert_eq!(set.status(), 200);
        let owner = json!({ "owner": { "handle": "ada", "name": "Ada Byron", "avatar": avatar } });
        assert_eq!(set.json::<Value>().await.unwrap(), owner);
        let read = client.get(&url).bearer_auth(&guest_token).send().await.unwrap();
        assert_eq!(read.json::<Value>().await.unwrap(), owner);
        assert_eq!(client.get(&url).send().await.unwrap().status(), 401);

        let adopt = format!("{url}/adopt");
        let other = json!({ "name": "Ada elsewhere", "avatar": null });
        assert_eq!(client.post(&adopt).bearer_auth(&guest_token).json(&other).send().await.unwrap().status(), 403);
        let answer: Value = client.post(&adopt).bearer_auth("server-token").json(&other).send().await.unwrap().json().await.unwrap();
        assert_eq!(answer, json!({ "adopted": false, "owner": owner["owner"] }));
    }

    #[tokio::test]
    async fn only_the_owner_and_thread_author_can_settle_and_unsettle_over_http() {
        let s = serve().await;
        let (author, author_token) = s.board.engine.issue(Principal::guest("Grace").unwrap(), "Grace").unwrap();
        let (reader, reader_token) = s.board.engine.issue(Principal::guest("Lin").unwrap(), "Lin").unwrap();
        let owner = s.board.user();
        s.board.engine.create_grants(&owner, &[json!({
            "principals": [
                { "kind": "user", "userId": author.principal.id },
                { "kind": "user", "userId": reader.principal.id },
            ],
            "can": { "news": ["read", "post"] },
        })]).unwrap();
        let client = crate::http();
        let post = |path: &str, token: &str, body: Value| {
            client.post(format!("{}{path}", s.url)).bearer_auth(token).json(&body).send()
        };
        let root: Value = post("/messages", &author_token, json!({ "channel": "news", "text": "Guest thread" }))
            .await.unwrap().error_for_status().unwrap().json().await.unwrap();
        let root = root["message"]["id"].as_str().unwrap();
        let settle = format!("/threads/{root}/settle");
        let unsettle = format!("/threads/{root}/unsettle");
        assert_eq!(post(&settle, &reader_token, Value::Null).await.unwrap().status(), 403);
        assert_eq!(post(&settle, &author_token, Value::Null).await.unwrap().status(), 200);
        let head = s.board.engine.head();
        assert_eq!(post(&settle, &author_token, Value::Null).await.unwrap().status(), 200);
        assert_eq!(s.board.engine.head(), head);
        assert_eq!(post(&unsettle, &reader_token, Value::Null).await.unwrap().status(), 403);
        for token in [&author_token[..], &reader_token, "server-token"] {
            let response = post("/messages", token, json!({ "re": root, "text": "Reply" })).await.unwrap();
            assert_eq!(response.status(), 409);
            assert_eq!(response.json::<Value>().await.unwrap()["error"]["code"], "thread_settled");
        }
        assert_eq!(post(&unsettle, "server-token", Value::Null).await.unwrap().status(), 200);
        assert_eq!(post(&settle, "server-token", Value::Null).await.unwrap().status(), 200);
        assert_eq!(post(&unsettle, &author_token, Value::Null).await.unwrap().status(), 200);
        assert_eq!(post("/messages", &reader_token, json!({ "re": root, "text": "Reply" })).await.unwrap().status(), 201);
    }

    /// Board's own conformance kit, run whole. A skip is a hosted feature or a GitHub/project
    /// principal, which Carbon Board does not keep; a failure is a protocol difference.
    #[tokio::test]
    async fn boards_conformance_kit_finds_no_failure() {
        if vb().is_none() {
            eprintln!("skipped: no node_modules/.bin/vb; run pnpm install");
            return;
        }
        let s = serve().await;
        let mut cmd = tokio::process::Command::new(vb().unwrap());
        cmd.args(["conformance", "--json"]).env_clear().env("PATH", std::env::var("PATH").unwrap_or_default());
        cmd.env("HOME", &s.home).env("XDG_CONFIG_HOME", &s.home).env("BOARD_URL", &s.url).env("BOARD_TOKEN", "server-token");
        let out = tokio::time::timeout(Duration::from_secs(300), cmd.output()).await.expect("conformance in time").unwrap();
        let text = String::from_utf8_lossy(&out.stdout).into_owned();
        let report: Value = serde_json::from_str(&text[text.find('{').unwrap_or(0)..]).unwrap_or_else(|e| panic!("{e}: {text}{}", String::from_utf8_lossy(&out.stderr)));
        let checks = report["checks"].as_array().expect("checks");
        let failed: Vec<String> = checks.iter().filter(|c| c["status"] == "failed").map(|c| format!("{}: {}", c["name"], c["detail"])).collect();
        assert!(failed.is_empty(), "{failed:#?}");
        assert!(checks.iter().filter(|c| c["status"] == "passed").count() >= 60, "{report}");
    }

    #[tokio::test]
    async fn boards_own_cli_posts_reads_tails_and_works_tasks_on_carbon_board() {
        if vb().is_none() {
            eprintln!("skipped: no node_modules/.bin/vb; run pnpm install");
            return;
        }
        let s = serve().await;
        let (_, owner) = s.board.engine.issue(scratch::owner(), "vb").unwrap();
        let me = run(&s, &owner, &["whoami"]).await.unwrap();
        assert!(me.to_string().contains("local:user:ada"), "{me}");

        let posted = run(&s, &owner, &["post", "team/dev", "hello from vb", "--label", "kind=bug"]).await.unwrap();
        let root = posted["message"]["id"].as_str().unwrap().to_owned();
        let reply = run(&s, &owner, &["reply", &root, "a reply from vb"]).await.unwrap();
        assert_eq!(reply["message"]["re"], root.as_str());
        let read = run(&s, &owner, &["read", &root]).await.unwrap();
        assert_eq!(read["message"]["text"], "hello from vb", "{read}");
        assert_eq!(read["replies"][0]["text"], "a reply from vb");
        assert_eq!(read["message"]["labels"]["kind"], "bug");

        // What Carbon posts natively, vb waits for and follows live over SSE, with Carbon's profile on it.
        use super::super::backend::Board;
        let reply_id = reply["message"]["id"].as_str().unwrap().to_owned();
        let carbon = s.board.board.reply(&root, "Carbon's answer", "carbon-run-1").await.unwrap();
        let waited = run(&s, &owner, &["wait", "team/dev", "--after", &reply_id, "--timeout", "5"]).await.unwrap();
        assert_eq!(waited["event"]["message"]["id"], carbon.id.as_str(), "{waited}");
        assert_eq!(waited["event"]["message"]["by"]["profile"], "carbon");

        let mut tail = tokio::process::Command::new(vb().unwrap());
        tail.args(["tail", "team/dev", "--json"]).env_clear().env("PATH", std::env::var("PATH").unwrap_or_default());
        tail.env("HOME", &s.home).env("XDG_CONFIG_HOME", &s.home).env("BOARD_URL", &s.url).env("BOARD_TOKEN", &owner);
        let mut tail = tail.stdout(std::process::Stdio::piped()).kill_on_drop(true).spawn().unwrap();
        let mut lines = tokio::io::AsyncBufReadExt::lines(tokio::io::BufReader::new(tail.stdout.take().unwrap()));
        tokio::time::sleep(Duration::from_secs(2)).await;
        let live = s.board.say("team/dev", "said while vb tails");
        let line = tokio::time::timeout(Duration::from_secs(20), lines.next_line()).await.expect("a tailed event in time").unwrap().unwrap();
        assert!(line.contains(&format!("\"id\":\"{live}\"")), "{line}");
        drop(tail);

        let task = run(&s, &owner, &["tasks", "create", "work/q", "fix the build", "--label", "step=fix"]).await.unwrap();
        let task_id = task["task"]["id"].as_str().unwrap().to_owned();
        let claimed = s.board.board.claim_ready("work/q", &[("step".into(), "fix".into())], Duration::ZERO).await.unwrap().unwrap();
        assert_eq!(claimed.task.id, task_id);
        s.board.board.complete(&task_id, &claimed.lease, "built").await.unwrap();
        let done = run(&s, &owner, &["read", &task_id]).await.unwrap();
        assert_eq!(done["message"]["task"]["state"], "completed", "{done}");

        // A guest's token reads nothing the owner did not open to it.
        let (_, guest) = s.board.engine.issue(Principal::guest("Grace").unwrap(), "Grace").unwrap();
        let hidden = run(&s, &guest, &["read", &root]).await;
        assert!(hidden.is_err(), "{hidden:?}");
        run(&s, &owner, &["grants", "create", "--user", "guest-grace", "--can", "team/dev=read"]).await.unwrap();
        let shown = run(&s, &guest, &["read", &root]).await.unwrap();
        assert_eq!(shown["message"]["text"], "hello from vb");
        assert!(run(&s, &guest, &["post", "team/dev", "can I?"]).await.is_err(), "read alone does not post");
        assert!(run(&s, "not-a-token", &["read", &root]).await.is_err());
    }
}
