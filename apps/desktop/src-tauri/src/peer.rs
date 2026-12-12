//! Who is on the other end of the orchestration socket, as the kernel says rather than
//! as the request claims. A caller is verified as a session when its process descends
//! from that session's agent child, which this server spawned. Anything else — no
//! peer credentials, a pid outside every agent's tree, a request forwarded from
//! another machine — is unverified, and whatever trusts this fails closed.

use std::collections::HashSet;

tokio::task_local! {
    static CALLER_PID: Option<u32>;
}

/// The pid of the process on the other end of `stream`, as the kernel reports it.
#[cfg(unix)]
pub fn peer_pid(stream: &tokio::net::UnixStream) -> Option<u32> {
    stream.peer_cred().ok().and_then(|c| c.pid()).and_then(|p| u32::try_from(p).ok())
}

#[cfg(windows)]
tokio::task_local! {
    static CALLER_PROCESS: carbon_proto::windows::Process;
}

/// Pins the verified Windows client process for the entire request, preventing PID reuse.
#[cfg(windows)]
pub async fn with_process<F: std::future::Future>(process: carbon_proto::windows::Process, work: F) -> F::Output {
    let pid = process.id();
    CALLER_PROCESS.scope(process, with_caller(Some(pid), work)).await
}

/// Runs `work` knowing the socket caller's pid, for [`caller_pid`] to read.
pub async fn with_caller<F: std::future::Future>(pid: Option<u32>, work: F) -> F::Output {
    CALLER_PID.scope(pid, work).await
}

/// The local socket caller's pid. `None` off that socket, such as a request another
/// machine forwarded.
pub fn caller_pid() -> Option<u32> {
    CALLER_PID.try_with(|p| *p).ok().flatten()
}

/// A process's parent, from the kernel.
pub fn parent_pid(pid: u32) -> Option<u32> {
    #[cfg(target_os = "macos")]
    {
        let mut info: libc::proc_bsdinfo = unsafe { std::mem::zeroed() };
        let size = std::mem::size_of::<libc::proc_bsdinfo>() as libc::c_int;
        // SAFETY: `info` is a zeroed buffer of exactly the size passed.
        let got = unsafe { libc::proc_pidinfo(pid as libc::c_int, libc::PROC_PIDTBSDINFO, 0, (&mut info as *mut libc::proc_bsdinfo).cast(), size) };
        (got == size).then_some(info.pbi_ppid)
    }
    #[cfg(target_os = "linux")]
    {
        // The parent is the field after the command's closing paren, which may itself hold spaces.
        let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
        stat.rsplit_once(')')?.1.split_whitespace().nth(1)?.parse().ok()
    }
    #[cfg(windows)]
    {
        carbon_proto::windows::Process::open(pid).ok()?.parent().ok().map(|p| p.id())
    }
}

/// Whether `pid` is `ancestor` or runs beneath it, walking parents up to init. Bounded,
/// and a cycle in the table ends the walk.
pub fn descends_from(pid: u32, ancestor: u32, parent_of: impl Fn(u32) -> Option<u32>) -> bool {
    let (mut at, mut seen) = (pid, HashSet::new());
    while at > 1 && seen.len() < 256 && seen.insert(at) {
        if at == ancestor {
            return true;
        }
        match parent_of(at) {
            Some(parent) => at = parent,
            None => return false,
        }
    }
    false
}

/// The claimed session when the socket caller really runs under that session's agent,
/// else `None`. `child` is the session's live agent pid.
pub fn verified(claimed: Option<&str>, caller: Option<u32>, child: Option<u32>, parent_of: impl Fn(u32) -> Option<u32>) -> Option<String> {
    let (claimed, caller, child) = (claimed?, caller?, child?);
    descends_from(caller, child, parent_of).then(|| claimed.to_owned())
}

/// Whether the socket caller runs inside any live session's agent, whatever it
/// claims. `None` when that cannot be told: a session's slot stayed busy.
/// A request forwarded from another machine has no local caller and is not.
pub async fn inside_a_session() -> Option<bool> {
    let children = crate::session::manager().child_pids(std::time::Duration::from_secs(2)).await?;
    #[cfg(unix)]
    {
        let Some(caller) = caller_pid() else { return Some(false) };
        Some(children.into_iter().any(|child| descends_from(caller, child, parent_pid)))
    }
    #[cfg(windows)]
    {
        Some(CALLER_PROCESS.try_with(|process| children.iter().any(|child| process.descends_from(*child))).unwrap_or(false))
    }
}

/// [`verified`] against this server's live sessions and the kernel's process table.
pub async fn verified_session(claimed: Option<&str>) -> Option<String> {
    let child = match claimed {
        Some(id) => crate::session::manager().child_pid(id).await,
        None => None,
    };
    #[cfg(unix)]
    { verified(claimed, caller_pid(), child, parent_pid) }
    #[cfg(windows)]
    {
        let (claimed, child) = (claimed?, child?);
        CALLER_PROCESS.try_with(|process| process.descends_from(child))
            .unwrap_or(false).then(|| claimed.to_owned())
    }
}

/// The live session whose agent the socket caller runs under, whatever it
/// claims: the claim when it verifies, else whichever session's agent the
/// caller descends from. `None` for a caller under no agent — a terminal, or a
/// process cut loose from its agent's tree, which the kernel can no longer place.
pub async fn calling_session(claimed: Option<&str>) -> Option<String> {
    if let Some(id) = verified_session(claimed).await {
        return Some(id);
    }
    let children = crate::session::manager().agent_pids().await;
    #[cfg(unix)]
    {
        let mut line = vec![caller_pid()?];
        while line.len() < 256 {
            match parent_pid(*line.last()?) {
                Some(parent) if parent > 1 && !line.contains(&parent) => line.push(parent),
                _ => break,
            }
        }
        nearest(&line, &children)
    }
    #[cfg(windows)]
    {
        children.into_iter().find_map(|(id, child)| {
            CALLER_PROCESS.try_with(|process| process.descends_from(child)).unwrap_or(false).then_some(id)
        })
    }
}

/// The session whose agent comes first in `line`, the caller and then its
/// ancestors, nearest first.
#[cfg(unix)]
fn nearest(line: &[u32], children: &[(String, u32)]) -> Option<String> {
    line.iter().find_map(|pid| children.iter().find(|(_, child)| child == pid).map(|(id, _)| id.clone()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    // An agent (100) runs a shell (101) that runs the CLI (102); another agent (200)
    // runs its own CLI (201); 300 is any process outside both trees.
    fn table() -> impl Fn(u32) -> Option<u32> {
        let parents: HashMap<u32, u32> = [(100, 50), (101, 100), (102, 101), (200, 50), (201, 200), (300, 50), (50, 1)].into();
        move |pid| parents.get(&pid).copied()
    }

    #[test]
    fn only_a_caller_under_the_claimed_sessions_agent_is_verified() {
        assert_eq!(verified(Some("a"), Some(102), Some(100), table()).as_deref(), Some("a"));
        // Claiming another session's ID from inside your own tree verifies nothing.
        assert_eq!(verified(Some("a"), Some(201), Some(100), table()), None);
        // No peer credentials, a pid outside every agent, a session with no live child.
        assert_eq!(verified(Some("a"), None, Some(100), table()), None);
        assert_eq!(verified(Some("a"), Some(300), Some(100), table()), None);
        assert_eq!(verified(Some("a"), Some(102), None, table()), None);
        assert_eq!(verified(None, Some(102), Some(100), table()), None);
        // A table with a loop ends the walk.
        assert!(!descends_from(7, 100, |p| Some(if p == 7 { 8 } else { 7 })));
    }

    #[cfg(unix)]
    #[test]
    fn the_nearest_agent_above_the_caller_names_the_session() {
        let children = [("a".to_string(), 100), ("b".to_string(), 200)];
        assert_eq!(nearest(&[102, 101, 100, 50], &children).as_deref(), Some("a"));
        assert_eq!(nearest(&[300, 50], &children), None);
    }

    #[tokio::test]
    async fn the_kernel_names_a_childs_parent_and_off_the_socket_no_caller_is_known() {
        #[cfg(unix)]
        let mut child = std::process::Command::new("/bin/sleep").arg("5").spawn().unwrap();
        #[cfg(windows)]
        let mut child = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--ignored", "--exact", "peer::tests::windows_child_process"])
            .spawn().unwrap();
        let pid = child.id();
        assert_eq!(parent_pid(pid), Some(std::process::id()));
        assert!(descends_from(pid, std::process::id(), parent_pid));
        let _ = child.kill();
        let _ = child.wait();
        assert_eq!(caller_pid(), None, "a remote or forwarded request has no caller");
    }

    #[tokio::test]
    #[cfg(unix)]
    async fn a_socket_caller_is_known_by_its_pid() {
        let (ours, theirs) = tokio::net::UnixStream::pair().unwrap();
        let seen = with_caller(peer_pid(&ours), async { caller_pid() }).await;
        drop(theirs);
        assert_eq!(seen, Some(std::process::id()));
    }

    #[cfg(windows)]
    #[test]
    #[ignore]
    fn windows_child_process() {
        std::thread::sleep(std::time::Duration::from_secs(30));
    }
}
