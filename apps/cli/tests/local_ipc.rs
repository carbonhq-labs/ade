mod support;

#[path = "../../desktop/src-tauri/src/peer.rs"]
mod peer;

mod session {
    pub struct Manager;
    pub fn manager() -> &'static Manager {
        &Manager
    }
    impl Manager {
        pub async fn child_pid(&self, id: &str) -> Option<u32> {
            (id == "ours").then_some(std::process::id())
        }
        pub async fn child_pids(&self, _wait: std::time::Duration) -> Option<Vec<u32>> {
            Some(vec![std::process::id()])
        }
        pub async fn agent_pids(&self) -> Vec<(String, u32)> {
            vec![("ours".into(), std::process::id())]
        }
    }
}

#[test]
fn forwarded_requests_have_no_local_identity() {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    assert_eq!(runtime.block_on(peer::verified_session(Some("ours"))), None);
}

/// A caller that claims nothing, or another session, is still placed under the
/// agent it runs beneath, so dropping `CARBON_SESSION_ID` hides nobody.
#[cfg(unix)]
#[test]
fn a_caller_claiming_nothing_is_placed_by_its_process_tree() {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    let placed = runtime.block_on(peer::with_caller(Some(std::process::id()), async {
        (peer::calling_session(None).await, peer::calling_session(Some("someone-else")).await)
    }));
    assert_eq!(placed, (Some("ours".into()), Some("ours".into())));
    assert_eq!(runtime.block_on(peer::calling_session(None)), None, "a forwarded request has no caller to place");
}

#[cfg(windows)]
#[test]
fn another_server_cannot_replace_the_first_pipe_instance() {
    let listener = support::Listener::new();
    assert_eq!(
        listener.duplicate_bind().unwrap_err().kind(),
        std::io::ErrorKind::PermissionDenied
    );
}

#[cfg(windows)]
#[test]
fn native_cli_identity_is_kernel_reported_and_session_claims_are_checked() {
    use std::io::{BufRead, BufReader, Write};
    let listener = support::Listener::new();
    let endpoint = listener.path().to_owned();
    let server = std::thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        let process = stream.client_process().unwrap();
        let pid = process.id();
        assert_ne!(pid, std::process::id());
        assert_eq!(
            peer::verified(
                Some("other-agent"),
                Some(std::process::id()),
                Some(pid),
                peer::parent_pid
            ),
            None
        );
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        runtime.block_on(peer::with_process(process, async {
            assert_eq!(peer::caller_pid(), Some(pid));
            assert_eq!(
                peer::verified_session(Some("ours")).await.as_deref(),
                Some("ours")
            );
            assert_eq!(peer::verified_session(Some("someone-else")).await, None);
        }));
        let mut line = String::new();
        BufReader::new(&stream).read_line(&mut line).unwrap();
        let envelope: carbon_proto::Envelope = serde_json::from_str(&line).unwrap();
        assert!(matches!(
            envelope.request,
            carbon_proto::Request::ListSessions(_)
        ));
        writeln!(
            stream,
            "{}",
            serde_json::json!({"status":"listed","sessions":[]})
        )
        .unwrap();
    });
    let result = std::process::Command::new(env!("CARGO_BIN_EXE_carbon"))
        .args(["session", "ls", "--json"])
        .env("CARBON_ENDPOINT", endpoint)
        .env_remove("CARBON_HOME")
        .output()
        .unwrap();
    let served = server.join();
    assert!(
        result.status.success(),
        "CLI exited with {}. stderr: {}",
        result.status, String::from_utf8_lossy(&result.stderr)
    );
    served.unwrap();
    assert_eq!(String::from_utf8_lossy(&result.stdout).trim(), "[]");
}
