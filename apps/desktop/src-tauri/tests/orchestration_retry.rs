#![cfg(all(feature = "serve", unix))]

use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use std::{
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    net::UnixStream,
    process::{Child, Command},
    time::timeout,
};

struct Fixture(PathBuf);

impl Fixture {
    fn new() -> Self {
        let root = PathBuf::from("/tmp").join(format!("carbon-retry-{}", uuid::Uuid::now_v7()));
        for dir in ["data", "bin", "project"] {
            std::fs::create_dir_all(root.join(dir)).unwrap();
        }
        let fixture = Self(root);
        let project = fixture.0.join("project");
        for args in [
            vec!["init", "-b", "main"],
            vec![
                "-c",
                "user.name=Fixture",
                "-c",
                "user.email=fixture@example.test",
                "commit",
                "--allow-empty",
                "-m",
                "fixture",
            ],
        ] {
            assert!(std::process::Command::new("git")
                .args(args)
                .current_dir(&project)
                .output()
                .unwrap()
                .status
                .success());
        }
        let claude = fixture.0.join("bin/claude");
        std::fs::write(&claude, r#"#!/usr/bin/env python3
import json, os, sys
if '--input-format' not in sys.argv:
    print('2.1.325')
    sys.exit(0)
for line in sys.stdin:
    frame = json.loads(line)
    if frame.get('type') != 'user':
        continue
    with open(os.environ['CARBON_RETRY_PROMPTS'], 'a') as log:
        log.write(json.dumps(frame) + '\n')
    if 'automation approval fixture' in json.dumps(frame):
        assert sys.argv[sys.argv.index('--permission-mode')+1] == 'manual'
        print(json.dumps({'type':'system','subtype':'init','session_id':os.environ['CARBON_SESSION_ID'],
            'cwd':os.getcwd(),'tools':['Bash'],'mcp_servers':[],'model':'opus','permissionMode':'default',
            'claude_code_version':'2.1.325','agents':[],'fast_mode_state':'off'}), flush=True)
        print(json.dumps({'type':'control_request','request_id':'approval-fixture','request':{
            'subtype':'can_use_tool','tool_name':'Bash','tool_use_id':'fixture-tool','input':{'command':'pwd'}}}), flush=True)
        for response in sys.stdin:
            decision = json.loads(response).get('response', {})
            if decision.get('request_id') == 'approval-fixture':
                assert decision['response']['behavior'] == 'allow'
                break
        else:
            sys.exit(0)
    limited = 'rate limited fixture' in json.dumps(frame)
    if limited:
        print(json.dumps({'type':'rate_limit_event','rate_limit_info':{
            'status':'rejected','resetsAt':4070908800,'isUsingOverage':False},
            'uuid':'limit','session_id':os.environ['CARBON_SESSION_ID']}), flush=True)
    print(json.dumps({'type':'result', 'subtype':'success', 'is_error':limited,
        'result':'Usage limit reached' if limited else 'fixture complete', 'duration_ms':1, 'duration_api_ms':1,
        'num_turns':1, 'session_id':os.environ['CARBON_SESSION_ID'],
        'total_cost_usd':0, 'modelUsage':{}, 'usage':{'input_tokens':0,'output_tokens':0,'cache_creation_input_tokens':0,'cache_read_input_tokens':0}}), flush=True)
"#).unwrap();
        std::fs::set_permissions(claude, std::fs::Permissions::from_mode(0o755)).unwrap();
        fixture
    }

    async fn start(&self) -> Child {
        let data = self.0.join("data");
        let mut child = Command::new(env!("CARGO_BIN_EXE_carbon-serve"))
            .args(["--port", "0"])
            .env("CARBON_HOME", &data)
            .env("CARBON_NO_ANALYTICS", "1")
            .env("CARBON_RETRY_PROMPTS", self.0.join("prompts.jsonl"))
            .env(
                "PATH",
                std::env::join_paths([
                    self.0.join("bin"),
                    PathBuf::from("/opt/homebrew/bin"),
                    PathBuf::from("/usr/local/bin"),
                    PathBuf::from("/usr/bin"),
                    PathBuf::from("/bin"),
                ])
                .unwrap(),
            )
            .stdout(Stdio::null())
            .stderr(Stdio::from(
                std::fs::File::create(self.0.join("server.log")).unwrap(),
            ))
            .kill_on_drop(true)
            .spawn()
            .unwrap();
        timeout(Duration::from_secs(15), async {
            loop {
                let port_owner = std::fs::read_to_string(data.join("serve-port"))
                    .ok()
                    .and_then(|s| s.lines().nth(2)?.parse::<u32>().ok());
                if port_owner == child.id()
                    && port_owner.is_some()
                    && data.join("serve-token").exists()
                    && UnixStream::connect(data.join("carbon.sock")).await.is_ok()
                {
                    break;
                }
                assert!(
                    child.try_wait().unwrap().is_none(),
                    "server exited before listening"
                );
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .unwrap_or_else(|error| {
            panic!(
                "{error}: {}",
                std::fs::read_to_string(self.0.join("server.log")).unwrap_or_default()
            )
        });
        child
    }

    async fn ask(&self, request: &Value) -> Value {
        timeout(
            Duration::from_secs(20),
            request_at(&self.0.join("data/carbon.sock"), request),
        )
        .await
        .unwrap()
    }

    fn create(&self, id: Option<&str>) -> Value {
        let mut request = json!({"v":16,"cmd":"create_session","prompt":"opening fixture prompt",
            "projectPath":self.0.join("project"),"base":"HEAD","title":"retry fixture",
            "model":"opus","harness":"claude_code"});
        if let Some(id) = id {
            request["requestId"] = json!(id);
        }
        request
    }

    async fn forward(&self, request: &Value, source: &str, fingerprint: &str) -> Value {
        self.call("orchestrate", json!({"line":request.to_string(),"requestSource":source,"requestFingerprint":fingerprint})).await
    }

    async fn call(&self, command: &str, args: Value) -> Value {
        self.try_call(command, args).await.unwrap()
    }

    async fn try_call(&self, command: &str, args: Value) -> Result<Value, Value> {
        let port = std::fs::read_to_string(self.0.join("data/serve-port")).unwrap();
        let token = std::fs::read_to_string(self.0.join("data/serve-token")).unwrap();
        let (mut socket, _) = tokio_tungstenite::connect_async(format!(
            "ws://127.0.0.1:{}",
            port.lines().next().unwrap()
        ))
        .await
        .unwrap();
        socket
            .send(tokio_tungstenite::tungstenite::Message::text(
                json!({"v":1,"token":token.trim()}).to_string(),
            ))
            .await
            .unwrap();
        socket
            .send(tokio_tungstenite::tungstenite::Message::text(
                json!({"id":1,"cmd":command,"args":args}).to_string(),
            ))
            .await
            .unwrap();
        timeout(Duration::from_secs(20), async {
            loop {
                let frame = socket.next().await.unwrap().unwrap();
                if !frame.is_text() {
                    continue;
                }
                let reply: Value = serde_json::from_str(frame.to_text().unwrap()).unwrap();
                if reply["id"] == 1 {
                    return match reply.get("err") {
                        Some(error) => Err(error.clone()),
                        None => Ok(reply["ok"].clone()),
                    };
                }
            }
        })
        .await
        .unwrap()
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

async fn request_at(socket: &Path, request: &Value) -> Value {
    let mut stream = UnixStream::connect(socket).await.unwrap();
    stream
        .write_all(format!("{request}\n").as_bytes())
        .await
        .unwrap();
    let mut response = String::new();
    BufReader::new(stream)
        .read_line(&mut response)
        .await
        .unwrap();
    serde_json::from_str(&response).unwrap()
}

#[tokio::test]
async fn socket_retries_preserve_one_worker_message_and_receipt_across_restart() {
    let fixture = Fixture::new();
    let mut server = fixture.start().await;
    let create = fixture.create(Some("create-once"));
    let socket = fixture.0.join("data/carbon.sock");
    // Drop the original connection before reading its reply, then race retries.
    let mut lost = UnixStream::connect(&socket).await.unwrap();
    lost.write_all(format!("{create}\n").as_bytes())
        .await
        .unwrap();
    drop(lost);
    let (first, second) = tokio::join!(fixture.ask(&create), fixture.ask(&create));
    assert_eq!(first["status"], "recorded", "{first}");
    assert_eq!(first, second);
    assert_eq!(first["response"]["status"], "created", "{first}");
    let session = first["receipt"]["sessionId"].as_str().unwrap();
    assert_eq!(first["response"]["session"]["sessionId"], session);

    let send = json!({"v":16,"cmd":"send_message","requestId":"send-once","sessionId":session,"prompt":"second fixture prompt"});
    let (sent, retried) = tokio::join!(fixture.ask(&send), fixture.ask(&send));
    assert_eq!(sent["status"], "recorded", "{sent}");
    assert_eq!(sent, retried);
    assert_eq!(sent["response"]["status"], "sent");
    let mut conflict = send.clone();
    conflict["prompt"] = json!("changed payload");
    let refused = fixture.ask(&conflict).await;
    assert_eq!(refused["status"], "error");
    assert!(refused["message"]
        .as_str()
        .unwrap()
        .contains("different payload"));

    timeout(Duration::from_secs(5), async {
        loop {
            if std::fs::read_to_string(fixture.0.join("prompts.jsonl"))
                .unwrap_or_default()
                .lines()
                .count()
                == 2
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .unwrap_or_else(|error| {
        panic!(
            "{error}: {}",
            std::fs::read_to_string(fixture.0.join("server.log")).unwrap_or_default()
        )
    });
    let index: Value =
        serde_json::from_slice(&std::fs::read(fixture.0.join("data/sessions/index.json")).unwrap())
            .unwrap();
    assert_eq!(index.as_array().unwrap().len(), 1);
    let worktrees = std::process::Command::new("git")
        .args(["worktree", "list", "--porcelain"])
        .current_dir(fixture.0.join("project"))
        .output()
        .unwrap();
    assert_eq!(
        String::from_utf8(worktrees.stdout)
            .unwrap()
            .lines()
            .filter(|line| line.starts_with("worktree "))
            .count(),
        2
    );
    server.kill().await.unwrap();
    server.wait().await.unwrap();
    let mut restarted = fixture.start().await;
    assert_eq!(fixture.ask(&create).await, first);
    assert_eq!(fixture.ask(&send).await, sent);
    assert_eq!(
        std::fs::read_to_string(fixture.0.join("prompts.jsonl"))
            .unwrap()
            .lines()
            .count(),
        2
    );
    restarted.kill().await.unwrap();
    restarted.wait().await.unwrap();
}

#[tokio::test]
async fn forwarding_replays_before_localization_and_scopes_terminal_callers() {
    let fixture = Fixture::new();
    let mut server = fixture.start().await;
    let request = fixture.create(Some("same-key"));
    let first = fixture.forward(&request, "origin-a", "original-hash").await;
    assert_eq!(first["status"], "recorded", "{first}");
    let mut changed_local_path = request.clone();
    changed_local_path["projectPath"] = json!("/a/path/that/no/longer/exists");
    assert_eq!(
        fixture
            .forward(&changed_local_path, "origin-a", "original-hash")
            .await,
        first
    );
    let conflict = fixture
        .forward(&request, "origin-a", "changed-original-hash")
        .await;
    assert_eq!(conflict["status"], "error", "{conflict}");
    let second = fixture.forward(&request, "origin-b", "original-hash").await;
    assert_eq!(second["status"], "recorded", "{second}");
    assert_ne!(
        first["receipt"]["sessionId"],
        second["receipt"]["sessionId"]
    );
    server.kill().await.unwrap();
    server.wait().await.unwrap();
}

#[tokio::test]
async fn validation_refusals_are_definite_and_legacy_requests_keep_their_response() {
    let fixture = Fixture::new();
    let mut server = fixture.start().await;
    let missing = json!({"v":16,"cmd":"send_message","sessionId":"missing","prompt":"brief","requestId":"missing-target"});
    let first = fixture.ask(&missing).await;
    assert_eq!(first["status"], "recorded", "{first}");
    assert_eq!(first["response"]["status"], "error", "{first}");
    assert_eq!(fixture.ask(&missing).await, first);
    let mut invalid = fixture.create(Some("blank-prompt"));
    invalid["prompt"] = json!("");
    assert_eq!(fixture.ask(&invalid).await["response"]["status"], "error");
    let legacy = fixture
        .ask(&json!({"v":6,"cmd":"send_message","sessionId":"missing","prompt":"brief"}))
        .await;
    assert_eq!(legacy["status"], "error");
    assert!(legacy.get("receipt").is_none());
    let created = fixture.ask(&fixture.create(None)).await;
    assert_eq!(created["status"], "created", "{created}");
    assert!(created.get("receipt").is_none());
    server.kill().await.unwrap();
    server.wait().await.unwrap();
}

#[tokio::test]
async fn a_source_server_prepares_identity_and_replays_a_remote_create() {
    let source = Fixture::new();
    let destination = Fixture::new();
    let mut source_server = source.start().await;
    let mut destination_server = destination.start().await;
    let port = std::fs::read_to_string(destination.0.join("data/serve-port")).unwrap();
    let token = std::fs::read_to_string(destination.0.join("data/serve-token")).unwrap();
    let added = source
        .ask(&json!({"v":9,"cmd":"add_server","name":"fixture-remote",
        "address":format!("ws://127.0.0.1:{}",port.lines().next().unwrap()),"token":token.trim()}))
        .await;
    assert_eq!(added["status"], "server", "{added}");
    let parent = source.ask(&source.create(None)).await;
    assert_eq!(parent["status"], "created", "{parent}");
    let parent_id = parent["session"]["sessionId"].as_str().unwrap();
    let mut create = destination.create(Some("forwarded-once"));
    create["parentSessionId"] = json!(parent_id);
    create.as_object_mut().unwrap().remove("v");
    let wrapped = json!({"v":16,"cmd":"on_machine","machine":"fixture-remote","request":create});
    let first = source.ask(&wrapped).await;
    assert_eq!(first["status"], "recorded", "{first}");
    assert_eq!(first["response"]["session"]["machine"], "fixture-remote");
    assert_eq!(source.ask(&wrapped).await, first);
    source
        .call("delete_session", json!({"sessionId":parent_id}))
        .await;
    assert_eq!(source.ask(&wrapped).await, first);
    let origin = std::fs::read_to_string(source.0.join("data/orchestration-origin")).unwrap();
    assert!(uuid::Uuid::parse_str(&origin).is_ok());
    let root = destination.0.join("data/orchestration-requests");
    let scopes: Vec<_> = std::fs::read_dir(&root).unwrap().collect();
    assert_eq!(scopes.len(), 1);
    source_server.kill().await.unwrap();
    source_server.wait().await.unwrap();
    let mut restarted = source.start().await;
    assert_eq!(source.ask(&wrapped).await, first);
    assert_eq!(
        std::fs::read_to_string(source.0.join("data/orchestration-origin")).unwrap(),
        origin
    );
    restarted.kill().await.unwrap();
    restarted.wait().await.unwrap();
    destination_server.kill().await.unwrap();
    destination_server.wait().await.unwrap();
}

#[tokio::test]
async fn tracked_creation_receipt_survives_an_unreadable_task_registry() {
    let fixture = Fixture::new();
    let mut server = fixture.start().await;
    let parent = fixture.ask(&fixture.create(None)).await;
    let mut create = fixture.create(Some("tracked-configuration"));
    create["v"] = json!(20);
    create["configuration"] = json!(true);
    create["parentSessionId"] = parent["session"]["sessionId"].clone();
    create["task"] = json!({"awaited":false});
    let original = fixture.ask(&create).await;
    assert_eq!(original["status"], "recorded", "{original}");
    let configuration = &original["response"]["task"]["configuration"];
    assert_eq!(configuration["model"], "opus", "{original}");
    let registry = std::fs::read_dir(fixture.0.join("data/delegated-tasks"))
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .find(|path| path.extension().is_some_and(|ext| ext == "json"))
        .unwrap();
    let backup = registry.with_extension("backup");
    std::fs::rename(&registry, &backup).unwrap();
    std::fs::create_dir(&registry).unwrap();
    let retry = fixture.ask(&create).await;
    assert_eq!(retry["status"], "recorded", "{retry}");
    assert_eq!(retry["response"]["task"]["configuration"], *configuration);
    std::fs::remove_dir(&registry).unwrap();
    std::fs::rename(&backup, &registry).unwrap();
    server.kill().await.unwrap();
    server.wait().await.unwrap();
}

async fn wait_for_run(fixture: &Fixture, automation: &Value, status: &str) -> Value {
    timeout(Duration::from_secs(15), async {
        loop {
            let view = fixture.call("list_automations", json!({})).await;
            if let Some(run) = view["runs"]
                .as_array()
                .unwrap()
                .iter()
                .rev()
                .find(|r| &r["automationId"] == automation)
            {
                if run["status"] == status {
                    return run.clone();
                }
            }
            tokio::time::sleep(Duration::from_millis(30)).await;
        }
    })
    .await
    .unwrap_or_else(|_| panic!("automation {automation} did not reach {status}"))
}

#[tokio::test]
async fn automation_claims_survive_restart_and_use_the_session_approval_channel() {
    let fixture = Fixture::new();
    let mut server = fixture.start().await;
    let project = fixture.0.join("project");
    let attached = fixture.call("add_project", json!({"path":project})).await;
    let mut spec = json!({
        "name":"Approval fixture", "prompt":"automation approval fixture", "project":attached[0]["path"],
        "harness":"claude_code", "model":"",
        "schedule":{"frequency":"daily","time":"09:00:00","timezone":"UTC"}
    });
    let daily = fixture.call("save_automation", json!({"spec":spec})).await;
    fixture
        .call("enable_automation", json!({"id":daily,"enabled":false}))
        .await;
    let before = fixture.call("list_automations", json!({})).await["automations"][0].clone();
    fixture.call("run_automation", json!({"id":daily})).await;
    let held = wait_for_run(&fixture, &daily, "needs_approval").await;
    let session = &held["sessionId"];
    fixture
        .call(
            "respond_permission",
            json!({"sessionId":session,"requestId":"approval-fixture","optionId":"once"}),
        )
        .await;
    assert_eq!(
        wait_for_run(&fixture, &daily, "succeeded").await["detail"],
        "fixture complete"
    );
    assert_eq!(
        fixture.call("list_automations", json!({})).await["automations"][0],
        before
    );

    fixture.call("run_automation", json!({"id":daily})).await;
    let interrupted = wait_for_run(&fixture, &daily, "needs_approval").await;
    assert_ne!(interrupted["sessionId"], *session);
    spec["prompt"] = json!("once after downtime");
    spec["schedule"] =
        json!({"frequency":"once","time":"09:00:00","timezone":"UTC","date":"2099-01-05"});
    let once = fixture.call("save_automation", json!({"spec":spec})).await;
    server.kill().await.unwrap();

    // Leave the durable file as it would look after downtime and a crash between transcript and run writes.
    let path = fixture.0.join("data/automations.json");
    let mut state: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    state["runs"][0]["status"] = json!("running");
    for a in state["automations"].as_array_mut().unwrap() {
        a["enabled"] = json!(true);
        a["nextRun"] = json!("2020-01-05T09:00:00Z");
        if a["id"] == once {
            a["spec"]["schedule"]["date"] = json!("2020-01-05");
        }
    }
    std::fs::write(&path, serde_json::to_vec(&state).unwrap()).unwrap();
    let mut restarted = fixture.start().await;
    wait_for_run(&fixture, &once, "succeeded").await;
    let view = fixture.call("list_automations", json!({})).await;
    let runs = view["runs"].as_array().unwrap();
    assert_eq!(runs.len(), 4);
    assert_eq!(runs[0]["status"], "succeeded");
    assert_eq!(runs[1]["status"], "interrupted");
    assert!(runs.iter().any(|r| r["automationId"] == daily
        && r["status"] == "skipped"
        && r["sessionId"].is_null()));
    restarted.kill().await.unwrap();
    let mut final_server = fixture.start().await;
    let final_view = fixture.call("list_automations", json!({})).await;
    assert_eq!(final_view, view);
    assert_eq!(
        std::fs::read_to_string(fixture.0.join("prompts.jsonl"))
            .unwrap()
            .lines()
            .count(),
        3
    );
    fixture.call("delete_automation", json!({"id":daily})).await;
    let snapshot = fixture
        .call("get_session_by_id", json!({"sessionId":session}))
        .await;
    assert_eq!(snapshot["sessionId"], *session);
    assert!(snapshot["events"]
        .as_array()
        .unwrap()
        .iter()
        .any(|e| e["payload"]["type"] == "turn_completed"));
    final_server.kill().await.unwrap();
}

#[tokio::test]
async fn only_user_followups_can_auto_continue_a_rate_limited_automation_session() {
    let fixture = Fixture::new();
    let mut server = fixture.start().await;
    let project = fixture.0.join("project");
    let attached = fixture.call("add_project", json!({"path":project})).await;
    let id = fixture.call("save_automation", json!({"spec":{
        "name":"Rate limit", "prompt":"rate limited fixture", "project":attached[0]["path"],
        "harness":"claude_code", "model":"opus",
        "schedule":{"frequency":"once","time":"09:00:00","date":"2099-01-05","timezone":"UTC"}
    }})).await;
    fixture.call("run_automation", json!({"id":id})).await;
    let run = wait_for_run(&fixture, &id, "failed").await;
    let session = &run["sessionId"];
    assert_eq!(run["detail"], "Usage limit reached");
    let args = json!({"sessionId":session});
    timeout(Duration::from_secs(10), async {
        loop {
            let view = fixture.call("get_session_by_id", args.clone()).await;
            if view["events"]
                .as_array()
                .unwrap()
                .iter()
                .any(|e| e["payload"]["type"] == "turn_completed")
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    })
    .await
    .unwrap();
    let item = fixture.call("session_index_item", args.clone()).await;
    assert!(item["continueAt"].is_null());
    fixture
        .call(
            "send_msg",
            json!({"sessionId":session,"prompt":"rate limited fixture",
        "attachmentPaths":[],"harness":"claude_code","model":"opus","permissionMode":"manual",
        "fast":false,"cwd":project,"useWorktree":false,"isNewSession":false}),
        )
        .await;
    timeout(Duration::from_secs(10), async {
        while fixture.call("session_index_item", args.clone()).await["continueAt"].is_null() {
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    })
    .await
    .unwrap();
    server.kill().await.unwrap();
}

#[tokio::test]
async fn vibe_refusal_keeps_confirmed_settings_and_holds_the_prompt() {
    let fixture = Fixture::new();
    let agent = fixture.0.join("bin/vibe-acp");
    std::fs::write(
        agent.with_extension("jsonl"),
        include_str!("../src/harness/agents/fixtures/vibe_turn.jsonl"),
    )
    .unwrap();
    std::fs::write(
        &agent,
        r#"#!/usr/bin/env python3
import json, os, sys
from pathlib import Path
session = json.loads(Path(__file__).with_suffix('.jsonl').read_text().splitlines()[0][3:])['result']
for line in sys.stdin:
    request = json.loads(line)
    method, params = request['method'], request.get('params', {})
    reply = {'jsonrpc':'2.0', 'id':request['id']}
    if method == 'initialize':
        reply['result'] = {'protocolVersion':1, 'agentCapabilities':{}}
    elif method == 'session/new':
        reply['result'] = session
    elif method == 'session/set_config_option':
        if params['value'] == 'auto-approve':
            reply['error'] = {'code':-32602, 'message':'auto-approve disabled'}
        else:
            for option in session['configOptions']:
                if option['id'] == params['configId']:
                    option['currentValue'] = params['value']
            reply['result'] = session
    elif method == 'session/prompt':
        with open(os.environ['CARBON_RETRY_PROMPTS'], 'a') as log:
            log.write(line)
        reply['result'] = {'stopReason':'end_turn'}
    else:
        reply['result'] = {}
    print(json.dumps(reply), flush=True)
"#,
    )
    .unwrap();
    std::fs::set_permissions(agent, std::fs::Permissions::from_mode(0o755)).unwrap();
    let mut server = fixture.start().await;
    let id = uuid::Uuid::now_v7().to_string();
    let mut args = json!({"sessionId":id, "prompt":"first", "attachmentPaths":[], "harness":"vibe",
        "model":"test", "effort":"low", "permissionMode":"manual", "fast":false,
        "cwd":fixture.0.join("project"), "useWorktree":false, "isNewSession":true});
    fixture.call("send_msg", args.clone()).await;
    let lookup = json!({"sessionId":id});
    timeout(Duration::from_secs(10), async {
        while fixture.call("session_index_item", lookup.clone()).await["status"] != "completed" {
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    })
    .await
    .unwrap();
    args["prompt"] = json!("held");
    args["effort"] = json!("high");
    args["permissionMode"] = json!("bypassPermissions");
    for new_session in [false, true] {
        args["isNewSession"] = json!(new_session);
        if new_session {
            args["sessionId"] = json!(uuid::Uuid::now_v7().to_string());
        }
        let error = fixture
            .try_call("send_msg", args.clone())
            .await
            .unwrap_err();
        assert!(
            error.to_string().contains("auto-approve disabled"),
            "{error}"
        );
        let item = fixture
            .call("session_index_item", json!({"sessionId":args["sessionId"]}))
            .await;
        assert_eq!(item["permissionMode"], "manual");
        assert_eq!(item["effort"], "high");
    }
    let prompts = std::fs::read_to_string(fixture.0.join("prompts.jsonl")).unwrap();
    assert_eq!(prompts.lines().count(), 1);
    server.kill().await.unwrap();
}
