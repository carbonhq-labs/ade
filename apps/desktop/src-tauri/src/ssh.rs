//! Reaching a remote `carbon-serve` through the reader's own SSH login. See
//! SSH-PLAN.md.
//!
//! **The system `ssh`, never a library.** It reads the reader's config, keys,
//! agent and `known_hosts`, so host keys are checked exactly as they would be
//! in a terminal and Carbon stores nothing but the destination.

use serde::{Deserialize, Serialize};
use std::{
    path::PathBuf,
    process::Stdio,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, BufReader},
    process::{Child, ChildStdin, ChildStdout},
};
#[cfg(test)]
use tokio::process::Command;
use ts_rs::TS;

#[cfg(unix)]
fn tool(name: &str) -> PathBuf {
    PathBuf::from("/usr/bin").join(name)
}

#[cfg(windows)]
fn tool(name: &str) -> PathBuf {
    let root = std::env::var_os("SystemRoot").unwrap_or_else(|| r"C:\Windows".into());
    let system = PathBuf::from(root).join("System32/OpenSSH").join(format!("{name}.exe"));
    if system.is_file() { system } else { PathBuf::from(format!("{name}.exe")) }
}

/// The machine logging in, in a failure's words: a Linux server runs this too.
const HERE: &str = if cfg!(target_os = "macos") { "This Mac" } else { "This machine" };

/// Where `carbon-serve` listens on the server, as `carbon setup` leaves it.
const REMOTE_PORT: u16 = carbon_proto::SERVE_PORT;

/// The longest line the script is read for, and the most of `carbon service
/// start`'s output kept. A server on the far side of a network decides what
/// it sends, and an unbounded `read_line` would grow until the app fell over.
const MAX_READ: usize = 4096;

/// A whole connect: login, script, `carbon service start`'s own 1.5s check.
const OPEN: Duration = Duration::from_secs(45);

const INSTALLER: &str = "https://carbonhq.sh/install.sh";

/// An install over a login: a package manager and five vendor scripts.
const INSTALLING: Duration = Duration::from_secs(30 * 60);

/// Where `carbon setup` puts agents (the CLI's `HOME_BIN_DIRS`). A non-login
/// `ssh host cmd` reads no `.profile`, so none of these are on its `PATH`.
const AGENT_DIRS: &str =
    "$HOME/.local/bin:$HOME/.grok/bin:$HOME/.pi/agent/bin:$HOME/.bun/bin:$HOME/.npm-global/bin";

/// What the reader typed, kept as typed: a `~/.ssh/config` alias stays an
/// alias, so every `ssh` here resolves it the way their terminal does.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Target {
    pub dest: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub port: Option<u16>,
}

impl Target {
    /// `ssh`'s own arguments for this target, ending in the destination.
    fn args(&self) -> Vec<String> {
        let mut args = Vec::new();
        if let Some(port) = self.port {
            args.extend(["-p".into(), port.to_string()]);
        }
        args.extend(["--".into(), self.dest.clone()]);
        args
    }

    /// The machine without the user, which is how a sentence names it.
    pub fn host(&self) -> &str {
        self.dest.rsplit('@').next().unwrap_or(&self.dest)
    }

    /// The line the reader would type, which is how a row names the server.
    pub fn line(&self) -> String {
        match self.port {
            Some(port) => format!("ssh -p {port} {}", self.dest),
            None => format!("ssh {}", self.dest),
        }
    }

    fn copy_id(&self) -> String {
        #[cfg(windows)]
        {
            let args = self.args().iter().map(|arg| local_quote(arg)).collect::<Vec<_>>().join(" ");
            let windows = powershell_remote(r#"$dir = Join-Path $env:USERPROFILE '.ssh'; New-Item -ItemType Directory -Force -Path $dir | Out-Null; $key = [Console]::In.ReadToEnd(); [IO.File]::AppendAllText((Join-Path $dir 'authorized_keys'), [Environment]::NewLine + $key, [Text.UTF8Encoding]::new($false))"#);
            let remote = local_quote(&format!("sh -c 'umask 077; mkdir -p ~/.ssh; cat >> ~/.ssh/authorized_keys' || {windows}"));
            return format!(r#"$key = Get-ChildItem "$env:USERPROFILE/.ssh/*.pub" | Select-Object -First 1; if (-not $key) {{ throw 'Create a key with ssh-keygen first.' }}; Get-Content $key.FullName | ssh {args} {remote}"#);
        }
        #[cfg(unix)]
        match self.port {
            Some(port) => format!("ssh-copy-id -p {port} {}", self.dest),
            None => format!("ssh-copy-id {}", self.dest),
        }
    }
}

/// Reads `ssh user@host`, `ssh -p 2222 alias`, or the same without `ssh`.
/// Every other option is refused: it belongs under a `Host` in the reader's
/// config, which every `ssh` this app runs reads anyway.
pub fn parse(line: &str) -> Result<Target, String> {
    let mut words = line.split_whitespace().peekable();
    if words.peek() == Some(&"ssh") {
        words.next();
    }
    let (mut dest, mut port) = (None, None);
    while let Some(word) = words.next() {
        let number = if word == "-p" {
            Some(words.next().ok_or("-p needs a port")?)
        } else {
            word.strip_prefix("-p").filter(|_| word.len() > 2)
        };
        if let Some(number) = number {
            port = Some(number.parse::<u16>().map_err(|_| format!("{number} is not a port"))?);
        } else if word.starts_with('-') {
            return Err(format!(
                "Only -p is understood here. Put {word} under a Host in ~/.ssh/config and use that name."
            ));
        } else if dest.replace(word).is_some() {
            return Err("Only one address, please: ssh user@address".into());
        }
    }
    let dest = dest.ok_or("Paste the line you use to log in: ssh user@address")?;
    // No shell sees it, so only `ssh` parsing it as something else matters.
    if !dest.chars().all(|c| c.is_ascii_alphanumeric() || "@._-:[]%".contains(c)) {
        return Err(format!("{dest} is not an address"));
    }
    // Kept even when 22: it overrides a `Port` the reader's config sets.
    Ok(Target { dest: dest.to_string(), port })
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, TS)]
#[ts(export, export_to = "events.ts")]
#[serde(rename_all = "snake_case")]
pub enum Stage {
    /// `ssh` is logging in.
    Connecting,
    /// Logged in; looking for Carbon and its token.
    Finding,
    /// The server was stopped, and `carbon service start` is running.
    Starting,
}

/// What the reader can do about a failure, drawn beside its sentence.
#[derive(Debug, Clone, PartialEq, Serialize, TS)]
#[ts(export, export_to = "events.ts")]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Fix {
    /// A line to run in the reader's own terminal.
    Copy { command: String },
    /// SSH has never met this server: show its key and ask.
    #[serde(rename_all = "camelCase")]
    TrustHost { host: String, key_type: String, fingerprint: String },
    /// Carbon is not on the server: the app can install it over the login.
    Install,
    /// The server's quick tunnel restarted under a new address, which only
    /// the reader can bring here; the token is kept.
    NewAddress,
}

#[derive(Debug, Clone, Serialize, TS)]
#[ts(export, export_to = "events.ts")]
#[serde(rename_all = "camelCase")]
pub struct Failure {
    pub message: String,
    pub fix: Option<Fix>,
    /// Trying again on its own would not help: a key, a host key, an install.
    /// A refused key retried every few seconds is also what fail2ban bans.
    #[serde(skip)]
    pub permanent: bool,
}

impl Failure {
    fn new(message: impl Into<String>, fix: Option<Fix>, permanent: bool) -> Self {
        Failure { message: message.into(), fix, permanent }
    }
}

/// A live login carrying the forward. Dropping it kills `ssh`, which closes the
/// forwarded socket, which is how the connection on top of it learns.
pub struct Tunnel {
    child: Child,
    windows_forward: Option<Forward>,
    // Held open: the remote script ends in `exec cat`, which exits on EOF.
    _stdin: ChildStdin,
    _stdout: BufReader<ChildStdout>,
    pub port: u16,
    pub token: String,
    /// The server's Remote access address, where it is on there.
    pub address: Option<String>,
    stderr: Arc<Mutex<String>>,
}

impl Tunnel {
    /// Whether `ssh` is still up, and with it the forward.
    pub fn alive(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None)) && self.windows_forward.as_mut().is_none_or(Forward::alive)
    }

    /// ssh's last word, for a connection that dropped while this was up — a
    /// refused forward, a dead link.
    pub fn said(&self) -> Option<String> {
        last_line(&self.stderr.lock().unwrap_or_else(|e| e.into_inner()))
    }
}

/// The script the login runs. Single-quoted whole by the caller, so it holds no
/// single quote and no backslash: the reader's login shell parses that quoting
/// first, and fish reads backslashes inside single quotes where sh does not.
const SCRIPT: &str = concat!(
    "PATH=\"$HOME/.local/bin:$PATH\"; echo CARBON-SSH hello; ",
    "command -v carbon >/dev/null 2>&1 || { echo CARBON-SSH missing; exit 0; }; ",
    "if ! systemctl --user is-active --quiet carbon 2>/dev/null && systemctl --user show-environment >/dev/null 2>&1; then ",
    "echo CARBON-SSH starting; if ! out=$(carbon service start 2>&1); then echo CARBON-SSH failed; echo \"$out\"; exit 0; fi; fi; ",
    "[ -r \"$HOME/.carbon/serve-token\" ] || { echo CARBON-SSH notoken; exit 0; }; ",
    "[ -r \"$HOME/.carbon/tunnel-url\" ] && echo \"CARBON-SSH tunnel $(cat \"$HOME/.carbon/tunnel-url\")\"; ",
    "echo \"CARBON-SSH token $(cat \"$HOME/.carbon/serve-token\")\"; exec cat",
);

const WINDOWS_PATH: &str = include_str!("ssh/path-windows.ps1");
const WINDOWS_SCRIPT: &str = include_str!("ssh/connect-windows.ps1");
const WINDOWS_INSTALL: &str = include_str!("ssh/install-windows.ps1");

/// One encoded argument survives both Unix login shells and Windows OpenSSH's cmd.exe.
fn powershell_remote(script: &str) -> String {
    use base64::Engine;
    let script = format!("[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); {script}");
    let bytes: Vec<u8> = script.encode_utf16().flat_map(u16::to_le_bytes).collect();
    format!("powershell.exe -NoLogo -NoProfile -NonInteractive -EncodedCommand {}", base64::engine::general_purpose::STANDARD.encode(bytes))
}

static WINDOWS_HOSTS: std::sync::LazyLock<Mutex<std::collections::HashSet<String>>> = std::sync::LazyLock::new(Default::default);

/// Windows OpenSSH's default shell has no sh; probe without depending on its quoting.
async fn windows_host(target: &Target) -> Result<bool, Failure> {
    let mut command = crate::binpath::command(tool("ssh"));
    let probe = command.args(["-o", "BatchMode=yes", "-o", "ConnectTimeout=10"])
        .args(target.args())
        .arg(powershell_remote("Write-Output 'CARBON-SSH windows'"))
        .stdin(Stdio::null()).kill_on_drop(true).output();
    let out = tokio::time::timeout(Duration::from_secs(15), probe).await
        .map_err(|_| Failure::new(format!("{} did not answer in time", target.host()), None, false))?
        .map_err(|e| Failure::new(format!("could not run ssh: {e}"), None, true))?;
    if out.status.code() == Some(255) {
        return Err(classify(&String::from_utf8_lossy(&out.stderr), target).await);
    }
    let windows = out.status.success() && String::from_utf8_lossy(&out.stdout).lines().any(|line| line.trim() == "CARBON-SSH windows");
    let mut hosts = WINDOWS_HOSTS.lock().unwrap_or_else(|e| e.into_inner());
    if windows { hosts.insert(target.line()); } else { hosts.remove(&target.line()); }
    Ok(windows)
}

/// Logs in, makes sure the server is up, reads its token and forwards a free
/// local port to it. `stage` hears each step as it happens.
pub async fn open(target: &Target, stage: impl Fn(Stage)) -> Result<Tunnel, Failure> {
    stage(Stage::Connecting);
    let windows = windows_host(target).await?;
    let script = if windows {
        powershell_remote(&format!("{WINDOWS_PATH}{WINDOWS_SCRIPT}"))
    } else {
        format!("sh -c '{SCRIPT}'")
    };
    let mut command = crate::binpath::command(tool("ssh"));
    let mut remote_port = None;
    // A desktop server chooses its port at startup, so the Windows forward waits for its receipt.
    let local_port = if windows {
        None
    } else {
        let port = free_port().map_err(|e| Failure::new(format!("no free local port: {e}"), None, false))?;
        command.args(["-L", &format!("127.0.0.1:{port}:127.0.0.1:{REMOTE_PORT}")]);
        Some(port)
    };
    let mut child = command
        .args(["-T", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", "-o", "ExitOnForwardFailure=yes"])
        .args(["-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=3"])
        .args(target.args())
        .arg(script)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| Failure::new(format!("could not run ssh: {e}"), None, true))?;

    let (stderr, _) = drain_stderr(&mut child);
    let stdin = child.stdin.take().expect("piped");
    let mut stdout = BufReader::new(child.stdout.take().expect("piped"));

    let mut address = None;
    let script = async {
        let mut line = String::new();
        let mut failed: Option<String> = None;
        loop {
            line.clear();
            let read = (&mut stdout).take(MAX_READ as u64).read_line(&mut line).await.unwrap_or(0);
            if read == 0 {
                return Err(failed);
            }
            if read == MAX_READ && !line.ends_with('\n') {
                return Ok(Err("oversize"));
            }
            let said = line.trim_end();
            if let Some(out) = failed.as_mut() {
                if out.len() < MAX_READ {
                    out.push_str(said);
                    out.push('\n');
                }
                continue;
            }
            match said.strip_prefix("CARBON-SSH ") {
                Some("hello") => stage(Stage::Finding),
                Some("starting") => stage(Stage::Starting),
                Some("missing") => return Ok(Err("missing")),
                Some("notoken") => return Ok(Err("notoken")),
                Some("failed") => failed = Some(String::new()),
                Some(rest) => {
                    if let Some(value) = rest.strip_prefix("port ") {
                        remote_port = value.parse::<u16>().ok().filter(|p| *p != 0);
                    }
                    if let Some(token) = rest.strip_prefix("token ") {
                        return Ok(Ok(token.trim().to_string()));
                    }
                    if let Some(url) = rest.strip_prefix("tunnel ") {
                        let url = url.trim();
                        address = url.starts_with("https://").then(|| url.to_string());
                    }
                }
                // Whatever a dotfile echoes on login.
                None => {}
            }
        }
    };
    let outcome = tokio::time::timeout(OPEN, script).await;
    let host = target.host();
    match outcome {
        Ok(Ok(Ok(token))) if !token.is_empty() => {
            let (port, windows_forward) = match local_port {
                Some(port) => (port, None),
                None => {
                    let remote = remote_port.ok_or_else(|| Failure::new("Invalid Windows server port", None, false))?;
                    let link = forward_to(target, "127.0.0.1", remote).await.map_err(|e| Failure::new(e, None, false))?;
                    (link.port, Some(link))
                }
            };
            Ok(Tunnel { child, windows_forward, _stdin: stdin, _stdout: stdout, port, token, address, stderr })
        }
        Ok(Ok(Ok(_) | Err("notoken"))) => Err(Failure::new(
            format!("Carbon is on {host} but its server has never run there."),
            Some(Fix::Copy { command: "carbon service start".into() }),
            true,
        )),
        Ok(Ok(Err("oversize"))) => Err(Failure::new(
            format!("{host} answered with something that is not Carbon."),
            None,
            true,
        )),
        Ok(Ok(Err(_))) => Err(Failure::new(
            format!("Carbon isn't installed on {host}."),
            Some(Fix::Install),
            true,
        )),
        Ok(Err(Some(out))) => Err(Failure::new(
            format!("Could not start the server on {host}: {}", out.trim()),
            None,
            true,
        )),
        Ok(Err(None)) => {
            // ssh exited before the script said anything useful: read why.
            let _ = tokio::time::timeout(Duration::from_secs(2), child.wait()).await;
            // The reader task may still hold the last chunk.
            tokio::time::sleep(Duration::from_millis(50)).await;
            let said = stderr.lock().unwrap_or_else(|e| e.into_inner()).clone();
            Err(classify(&said, target).await)
        }
        Err(_) => Err(Failure::new(format!("{host} did not answer in time"), None, false)),
    }
}

/// Reads why `ssh` gave up, in its own words.
async fn classify(stderr: &str, target: &Target) -> Failure {
    let host = target.host();
    if stderr.contains("REMOTE HOST IDENTIFICATION HAS CHANGED") {
        let name = resolve(target).await.map(|r| r.known_as()).unwrap_or_else(|_| host.to_string());
        return Failure::new(
            format!(
                "{host} is answering with a different host key than last time. That can mean \
                 someone is in the middle. If you know why it changed, remove the old key and try again:"
            ),
            Some(Fix::Copy { command: format!("ssh-keygen -R {}", local_quote(&name)) }),
            true,
        );
    }
    if stderr.contains("Host key verification failed") {
        return match scan(target).await {
            Ok(key) => Failure::new(
                format!("{HERE} has never connected to {host}."),
                Some(Fix::TrustHost { host: key.host, key_type: key.key_type, fingerprint: key.fingerprint }),
                true,
            ),
            Err(e) => Failure::new(format!("{HERE} has never connected to {host}, and {e}"), None, true),
        };
    }
    if stderr.contains("Permission denied") {
        return Failure::new(
            format!("{host} wants a password. Set up a key first, then try again:"),
            Some(Fix::Copy { command: target.copy_id() }),
            true,
        );
    }
    let said = last_line(stderr).unwrap_or_else(|| "ssh exited".into());
    Failure::new(format!("Could not reach {host}: {said}"), None, false)
}

/// A local port carrying a dev server on the far side, for the Mac's browser.
/// A login of its own, since nothing here shares one; dropping it kills `ssh`.
pub struct Forward {
    child: Child,
    pub port: u16,
}

impl Forward {
    pub fn alive(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }
}

/// Forwards a free local port to `localhost:<remote>` on the server. Ready
/// once the local end accepts; `ssh` exiting first says why it could not.
pub async fn forward(target: &Target, remote: u16) -> Result<Forward, String> {
    // Dev servers can bind ::1 alone. Carbon always binds IPv4 loopback.
    forward_to(target, "localhost", remote).await
}

async fn forward_to(target: &Target, host: &str, remote: u16) -> Result<Forward, String> {
    let port = free_port().map_err(|e| format!("no free local port: {e}"))?;
    let mut child = crate::binpath::command(tool("ssh"))
        .args(["-N", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", "-o", "ExitOnForwardFailure=yes"])
        .args(["-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=3"])
        .args(["-L", &format!("127.0.0.1:{port}:{host}:{remote}")])
        .args(target.args())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| format!("could not run ssh: {e}"))?;
    // Drained for the forward's whole life: a dead dev server makes ssh
    // complain on every connection, and a full pipe would stall the forward.
    let (stderr, drained) = drain_stderr(&mut child);
    let deadline = tokio::time::Instant::now() + Duration::from_secs(20);
    loop {
        if tokio::net::TcpStream::connect(("127.0.0.1", port)).await.is_ok() {
            return Ok(Forward { child, port });
        }
        if let Ok(Some(_)) = child.try_wait() {
            let _ = tokio::time::timeout(Duration::from_secs(1), drained).await;
            let said = last_line(&stderr.lock().unwrap_or_else(|e| e.into_inner()));
            let said = said.unwrap_or_else(|| "ssh exited".into());
            return Err(format!("Could not forward port {remote} from {}: {said}", target.host()));
        }
        if tokio::time::Instant::now() > deadline {
            return Err(format!("{} did not open port {remote} in time", target.host()));
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

/// Reads ssh's stderr until it closes, keeping only the tail, which is all
/// anything reads. The handle finishes when ssh has said its last.
fn drain_stderr(child: &mut Child) -> (Arc<Mutex<String>>, tokio::task::JoinHandle<()>) {
    let stderr = Arc::new(Mutex::new(String::new()));
    let pipe = child.stderr.take();
    let tail = stderr.clone();
    let handle = tokio::spawn(async move {
        let Some(mut pipe) = pipe else { return };
        let mut chunk = [0u8; 1024];
        while let Ok(n @ 1..) = pipe.read(&mut chunk).await {
            let mut said = tail.lock().unwrap_or_else(|e| e.into_inner());
            said.push_str(&String::from_utf8_lossy(&chunk[..n]));
            if said.len() > 8192 {
                let cut = said.len() - 4096;
                let cut = (cut..said.len()).find(|&i| said.is_char_boundary(i)).unwrap_or(0);
                said.drain(..cut);
            }
        }
    });
    (stderr, handle)
}

fn last_line(text: &str) -> Option<String> {
    text.lines().map(str::trim).filter(|l| !l.is_empty()).last().map(str::to_string)
}

fn free_port() -> std::io::Result<u16> {
    // ponytail: the port is free when asked and taken by ssh a moment later; a
    // loser of that race fails on ExitOnForwardFailure and the loop retries.
    Ok(std::net::TcpListener::bind("127.0.0.1:0")?.local_addr()?.port())
}

/// The bits of `ssh -G` that decide how `known_hosts` names a server.
struct Resolved {
    hostname: String,
    port: u16,
    alias: Option<String>,
    known_hosts: PathBuf,
    /// `HostKeyAlgorithms`, in ssh's order of preference.
    algorithms: Vec<String>,
    proxied: bool,
}

impl Resolved {
    /// The name ssh files a key under: the alias if one is set, `[host]:port`
    /// off 22.
    fn known_as(&self) -> String {
        let name = self.alias.clone().unwrap_or_else(|| self.hostname.clone());
        if self.port == 22 { name } else { format!("[{name}]:{}", self.port) }
    }
}

async fn resolve(target: &Target) -> Result<Resolved, String> {
    let out = crate::binpath::command(tool("ssh"))
        .arg("-G")
        .args(target.args())
        .stdin(Stdio::null())
        .output()
        .await
        .map_err(|e| format!("could not run ssh: {e}"))?;
    let text = String::from_utf8_lossy(&out.stdout);
    let field = |key: &str| {
        text.lines()
            .find_map(|l| l.strip_prefix(key)?.strip_prefix(' '))
            .map(str::trim)
            .filter(|v| !v.is_empty() && *v != "none")
            .map(str::to_string)
    };
    let home = std::env::home_dir().ok_or("no home directory")?;
    let known_hosts = field("userknownhostsfile")
        .map(|v| first_known_hosts_path(&v).to_string())
        .map(|p| match p.strip_prefix("~/").or_else(|| p.strip_prefix("~\\")) {
            Some(rest) => home.join(rest),
            None => PathBuf::from(p),
        })
        .unwrap_or_else(|| home.join(".ssh/known_hosts"));
    Ok(Resolved {
        hostname: field("hostname").ok_or("ssh could not resolve that name")?,
        port: field("port").and_then(|p| p.parse().ok()).unwrap_or(22),
        alias: field("hostkeyalias"),
        known_hosts,
        algorithms: field("hostkeyalgorithms").map(|v| v.split(',').map(str::to_string).collect()).unwrap_or_default(),
        proxied: field("proxyjump").is_some() || field("proxycommand").is_some(),
    })
}

/// ssh -G drops quotes, so splitting at every space truncates Windows user profiles.
fn first_known_hosts_path(value: &str) -> &str {
    let value = value.trim();
    if let Some(quote @ ('\'' | '"')) = value.chars().next() {
        return value[1..].split(quote).next().unwrap_or_default();
    }
    let rooted = |s: &str| s.starts_with(['/', '~', '\\'])
        || s.as_bytes().get(1) == Some(&b':') && s.as_bytes().get(2).is_some_and(|c| matches!(c, b'/' | b'\\'));
    if !rooted(value) { return value.split_whitespace().next().unwrap_or_default(); }
    for (at, c) in value.char_indices() {
        if c.is_whitespace() && rooted(value[at..].trim_start()) { return value[..at].trim_end(); }
    }
    value
}

struct ScannedKey {
    host: String,
    key_type: String,
    fingerprint: String,
    /// `<type> <base64>`, ready to file under a name.
    key: String,
    resolved: Resolved,
}

/// The server's host key as ssh would pick it — ED25519, then ECDSA, then RSA,
/// OpenSSH's own order — fetched with `ssh-keyscan` and fingerprinted the way
/// ssh's own question prints it.
async fn scan(target: &Target) -> Result<ScannedKey, String> {
    let resolved = resolve(target).await?;
    if resolved.proxied {
        return Err("it is reached through a jump host, which this app cannot check. Connect once with ssh in a terminal.".into());
    }
    let out = crate::binpath::command(tool("ssh-keyscan"))
        .args(["-T", "5", "-p", &resolved.port.to_string(), "--", &resolved.hostname])
        .stdin(Stdio::null())
        .output()
        .await
        .map_err(|e| format!("could not run ssh-keyscan: {e}"))?;
    let text = String::from_utf8_lossy(&out.stdout);
    let keys: Vec<(&str, &str)> = text
        .lines()
        .filter(|l| !l.starts_with('#'))
        .filter_map(|l| {
            let mut parts = l.split_whitespace();
            parts.next()?;
            Some((parts.next()?, parts.next()?))
        })
        .collect();
    let (kind, blob) = pick_key(&resolved.algorithms, &keys).ok_or(
        "none of its host keys is one your ssh config accepts. Connect once with ssh in a terminal.",
    )?;
    let key = format!("{kind} {blob}");
    let (key_type, fingerprint) = fingerprint(&key).await?;
    Ok(ScannedKey { host: target.host().to_string(), key_type, fingerprint, key, resolved })
}

/// The scanned key ssh will check: the first of its `HostKeyAlgorithms` the
/// server has a key for. Certificate and security-key algorithms name no plain
/// key keyscan returns; every `rsa-sha2-*` signs with an `ssh-rsa` key.
fn pick_key<'a>(algorithms: &[String], keys: &[(&'a str, &'a str)]) -> Option<(&'a str, &'a str)> {
    algorithms
        .iter()
        .filter(|alg| !alg.ends_with("-cert-v01@openssh.com") && !alg.contains("sk-"))
        .map(|alg| if alg.starts_with("rsa-sha2-") { "ssh-rsa" } else { alg.as_str() })
        .find_map(|kind| keys.iter().find(|(k, _)| *k == kind).copied())
}

/// `ssh-keygen -lf -` reads one public key and answers
/// `256 SHA256:… comment (ED25519)`.
async fn fingerprint(key: &str) -> Result<(String, String), String> {
    let printed = pipe("ssh-keygen", &["-lf", "-"], &format!("{key}\n")).await?;
    let mut parts = printed.split_whitespace();
    let fingerprint = parts.nth(1).ok_or("ssh-keygen printed no fingerprint")?.to_string();
    let key_type = printed
        .trim()
        .rsplit_once('(')
        .map(|(_, t)| t.trim_end_matches(')').to_string())
        .unwrap_or_default();
    Ok((key_type, fingerprint))
}

async fn pipe(program: &str, args: &[&str], input: &str) -> Result<String, String> {
    use tokio::io::AsyncWriteExt;
    let mut child = crate::binpath::command(tool(program))
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("could not run {program}: {e}"))?;
    let mut stdin = child.stdin.take().expect("piped");
    stdin.write_all(input.as_bytes()).await.map_err(|e| e.to_string())?;
    drop(stdin);
    let out = child.wait_with_output().await.map_err(|e| e.to_string())?;
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}

/// Files the server's key in `known_hosts` once the reader said yes to
/// `fingerprint`. The key is fetched again and must still be the one they saw;
/// only that one is written, so ssh then insists on exactly it.
pub async fn trust(target: &Target, fingerprint: &str) -> Result<(), String> {
    let key = scan(target).await?;
    if key.fingerprint != fingerprint {
        return Err(format!(
            "{} answered with a different key ({}) than the one you accepted. Nothing was saved.",
            key.host, key.fingerprint
        ));
    }
    // Unhashed even where `HashKnownHosts` is on: that option decides what ssh
    // writes, and ssh reads both forms.
    let line = format!("{} {}\n", key.resolved.known_as(), key.key);
    append(&key.resolved.known_hosts, &line)
        .map_err(|e| format!("could not write {}: {e}", key.resolved.known_hosts.display()))
}

fn append(path: &std::path::Path, line: &str) -> std::io::Result<()> {
    use std::io::Write;
    #[cfg(unix)]
    use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
    if let Some(dir) = path.parent() {
        let mut builder = std::fs::DirBuilder::new();
        builder.recursive(true);
        #[cfg(unix)]
        builder.mode(0o700);
        builder.create(dir)?;
    }
    let mut options = std::fs::OpenOptions::new();
    options.create(true).append(true);
    #[cfg(unix)]
    options.mode(0o600);
    let mut file = options.open(path)?;
    // A file whose last line has no newline would have this glued onto it.
    let ends_clean = std::fs::read(path).map(|b| b.last().is_none_or(|&c| c == b'\n')).unwrap_or(true);
    if !ends_clean {
        file.write_all(b"\n")?;
    }
    file.write_all(line.as_bytes())
}

/// A tool `carbon setup --install` takes, as a server has it.
#[derive(Debug, Clone, Serialize, TS)]
#[ts(export, export_to = "events.ts")]
pub struct Tool {
    pub id: String,
    pub name: String,
    pub found: bool,
}

/// What a server has before Carbon is installed on it.
#[derive(Debug, Clone, Serialize, TS)]
#[ts(export, export_to = "events.ts")]
#[serde(rename_all = "camelCase")]
pub struct Survey {
    /// `uname -s` on Unix, `Windows_NT` on a native Windows host.
    pub os: String,
    pub tools: Vec<Tool>,
    /// Where git is missing and this login has no admin rights to install it:
    /// the line to run as root, the one `carbon setup` would print.
    pub git_command: Option<String>,
}

/// `(id, name, bin)` of everything `carbon setup --install` takes, in its order.
fn setup_tools(windows: bool) -> Vec<(&'static str, &'static str, &'static str)> {
    let mut tools = vec![("git", "git", "git"), ("gh", "GitHub CLI", "gh")];
    if windows {
        tools.push(("ffmpeg", "FFmpeg", "ffmpeg"));
    }
    tools.extend(carbon_proto::AGENTS.iter()
        .filter(|a| !windows || a.windows_installer.is_some())
        .map(|a| (a.id, a.name, a.bin)));
    tools
}

// Match the standalone CLI's launchd domain and app ownership checks before installing.
const MAC_SETUP_CHECK: &str = r#"
if [ "$(uname -s)" = Darwin ]; then
    if [ -e "$HOME/Library/LaunchAgents/com.yogesh.carbon.server.plist" ] ||
       [ -e /Applications/Carbon.app ] || [ -e "$HOME/Applications/Carbon.app" ]; then
        echo "Open Carbon on the remote Mac. The app manages its server."
        exit 1
    fi
    if ! launchctl print "gui/$(id -u)" >/dev/null 2>&1; then
        echo "Log in to the desktop on the remote Mac with this account, then try again."
        exit 1
    fi
fi
"#;

/// Looks at a server with no Carbon on it: which tools it has, its package
/// manager, and whether this login can install git.
pub async fn survey(target: &Target) -> Result<Survey, Failure> {
    let windows = windows_host(target).await?;
    let tools = setup_tools(windows);
    let bins: Vec<_> = tools.iter().map(|t| t.2).collect();
    let managers: Vec<_> = carbon_proto::GIT_INSTALLS.iter().map(|g| g.0).collect();
    let script = if windows {
        format!("{WINDOWS_PATH}Write-Output 'CARBON-SSH hello'; Write-Output 'os Windows_NT'; foreach ($b in @({})) {{ if (Get-Command $b -ErrorAction SilentlyContinue) {{ Write-Output (\"found \" + $b) }} }}; if (Get-Command winget -ErrorAction SilentlyContinue) {{ Write-Output 'pm winget' }}; exit 0", bins.iter().map(|bin| format!("'{bin}'")).collect::<Vec<_>>().join(","))
    } else { format!(
        "PATH=\"{AGENT_DIRS}:$PATH\"; echo CARBON-SSH hello; {MAC_SETUP_CHECK} echo \"os $(uname -s)\"; \
         for b in {}; do command -v $b >/dev/null 2>&1 && echo \"found $b\"; done; \
         for m in {}; do command -v $m >/dev/null 2>&1 && {{ echo \"pm $m\"; break; }}; done; \
         {{ [ \"$(id -u)\" = 0 ] || sudo -n true 2>/dev/null; }} && echo admin; true",
        bins.join(" "),
        managers.join(" "),
    ) };
    let mut said = Vec::new();
    let ok = run_remote(target, &script, windows, Stdio::null(), Duration::from_secs(30), |line| said.push(line.to_string())).await?;
    if !ok {
        let message = said.pop().unwrap_or_else(|| format!("Could not check installed tools on {}.", target.host()));
        return Err(Failure::new(message, None, false));
    }
    let has = |what: &str| said.iter().any(|l| l == what);
    let found = |bin: &str| has(&format!("found {bin}"));
    let os = said.iter().find_map(|l| l.strip_prefix("os ")).unwrap_or_default().to_string();
    let manager = said.iter().find_map(|l| l.strip_prefix("pm "));
    let git_command = if windows && !found("git") {
        Some("winget install --id Git.Git --exact --source winget".into())
    } else { (!found("git") && !has("admin"))
        .then(|| carbon_proto::GIT_INSTALLS.iter().find(|g| Some(g.0) == manager))
        .flatten()
        .map(|(_, cmd)| format!("sudo sh -c '{cmd}'")) };
    Ok(Survey {
        os,
        tools: tools.iter().map(|&(id, name, bin)| Tool { id: id.into(), name: name.into(), found: found(bin) }).collect(),
        git_command,
    })
}

/// Installs Carbon and `picks` over the login, then starts the server: the
/// install line with its own setup skipped, since there is no terminal for it
/// to ask in, and `carbon setup --install` with the answers instead. Each line of
/// output goes to `line`.
pub async fn install(
    target: &Target,
    picks: &[String],
    select_setup: impl FnOnce() -> Option<PathBuf>,
    mut line: impl FnMut(&str),
) -> Result<(), Failure> {
    let windows = windows_host(target).await?;
    let tools = setup_tools(windows);
    // These reach a shell.
    if let Some(bad) = picks.iter().find(|p| !tools.iter().any(|t| t.0 == p.as_str())) {
        return Err(Failure::new(format!("{bad} is not something Carbon installs"), None, true));
    }
    let install = if picks.is_empty() { String::new() } else { format!(" --install {}", picks.join(",")) };
    let script = if windows {
        let probe = format!("{WINDOWS_PATH}Write-Output 'CARBON-SSH hello'; if (!(Get-Command carbon.exe -ErrorAction SilentlyContinue)) {{ exit 1 }}");
        if !run_remote(target, &probe, true, Stdio::null(), OPEN, |_| {}).await? {
            let path = select_setup().ok_or_else(|| Failure::new("No Windows installer selected.", None, false))?;
            let (file, script) = tokio::task::spawn_blocking(move || windows_upload(path)).await
                .map_err(|e| Failure::new(e.to_string(), None, false))?
                .map_err(|e| Failure::new(e.to_string(), None, false))?;
            line("Sending the Windows installer over SSH…");
            if !run_remote(target, &script, true, file.into(), INSTALLING, &mut line).await? {
                return Err(Failure::new(format!("Windows setup failed on {}.", target.host()), None, false));
            }
        }
        format!(r#"{WINDOWS_PATH}
Write-Output 'CARBON-SSH hello'
$carbon = Get-Command carbon.exe -ErrorAction SilentlyContinue
if (!$carbon) {{ Write-Output 'Could not find carbon.exe after setup.'; exit 1 }}
& $carbon.Source setup{install} 2>&1 | ForEach-Object {{ Write-Output $_ }}
exit $LASTEXITCODE
"#)
    } else { format!(
        "PATH=\"{AGENT_DIRS}:$PATH\"; echo CARBON-SSH hello; exec 2>&1; {MAC_SETUP_CHECK} \
         s=$(curl -fsSL {INSTALLER} 2>/dev/null || wget -qO- {INSTALLER} 2>/dev/null) \
         || {{ echo Could not download {INSTALLER}; exit 1; }}; \
         CARBON_UPDATING=1 sh -c \"$s\" && \"$HOME/.local/bin/carbon\" setup{install}"
    ) };
    if run_remote(target, &script, windows, Stdio::null(), INSTALLING, line).await? {
        Ok(())
    } else {
        Err(Failure::new(format!("The install on {} did not finish.", target.host()), None, false))
    }
}

fn windows_upload(path: PathBuf) -> std::io::Result<(std::fs::File, String)> {
    use sha2::{Digest, Sha256};
    use std::io::{Read, Seek};
    let mut file = std::fs::File::open(&path)?;
    let mut header = [0; 2];
    file.read_exact(&mut header)?;
    if !file.metadata()?.is_file() || &header != b"MZ" || !path.file_name().and_then(|n| n.to_str())
        .is_some_and(|n| n.starts_with("Carbon_") && n.ends_with("_x64-setup.exe")) {
        return Err(std::io::Error::other("Choose the Carbon x64 Windows setup executable."));
    }
    let mut hash = Sha256::new();
    hash.update(header);
    let mut buf = [0; 65536];
    loop {
        let length = file.read(&mut buf)?;
        if length == 0 { break; }
        hash.update(&buf[..length]);
    }
    file.rewind()?;
    let digest: String = hash.finalize().iter().map(|b| format!("{b:02x}")).collect();
    Ok((file, format!("$expected = '{digest}'; {WINDOWS_INSTALL}")))
}

/// Runs `script` over a login with no forward and answers whether it exited 0.
/// The script opens with `CARBON-SSH hello`; what it prints after that goes to
/// `line`, colour codes stripped. A login that never got that far fails the
/// way a connect does.
async fn run_remote(target: &Target, script: &str, windows: bool, input: Stdio, limit: Duration, mut line: impl FnMut(&str)) -> Result<bool, Failure> {
    let remote = if windows { powershell_remote(script) } else {
        // Fish also parses these quotes before sh sees the script.
        debug_assert!(!script.contains(['\'', '\\']), "{script}");
        format!("sh -c '{script}'")
    };
    let mut child = crate::binpath::command(tool("ssh"))
        .args(["-T", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10"])
        .args(["-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=3"])
        .args(target.args())
        .arg(remote)
        .stdin(input)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| Failure::new(format!("could not run ssh: {e}"), None, true))?;
    let mut pipe = child.stderr.take().expect("piped");
    let stderr = tokio::spawn(async move {
        let mut said = Vec::new();
        let _ = (&mut pipe).take(MAX_READ as u64).read_to_end(&mut said).await;
        // Drained past the cap, or a chatty ssh blocks on a full pipe.
        let _ = tokio::io::copy(&mut pipe, &mut tokio::io::sink()).await;
        String::from_utf8_lossy(&said).into_owned()
    });
    let mut stdout = BufReader::new(child.stdout.take().expect("piped"));
    let work = async {
        let (mut bytes, mut logged_in) = (Vec::new(), false);
        loop {
            bytes.clear();
            // Bytes, not `read_line`: the cap can split a character, which
            // `read_line` reports as an error and would end the read early.
            // A longer line arrives in pieces, which a log can stand.
            if (&mut stdout).take(MAX_READ as u64).read_until(b'\n', &mut bytes).await.unwrap_or(0) == 0 {
                break;
            }
            let text = plain(&String::from_utf8_lossy(&bytes));
            if logged_in {
                line(&text);
            } else {
                logged_in = text == "CARBON-SSH hello";
            }
        }
        (logged_in, child.wait().await.is_ok_and(|s| s.success()))
    };
    let Ok((logged_in, ok)) = tokio::time::timeout(limit, work).await else {
        return Err(Failure::new(format!("{} did not finish in time", target.host()), None, false));
    };
    if !logged_in {
        return Err(classify(&stderr.await.unwrap_or_default(), target).await);
    }
    Ok(ok)
}

/// A line of terminal output as text: the last of what `\r` redrew over it,
/// with colour and cursor codes taken out.
fn plain(line: &str) -> String {
    let line = line.trim_end();
    let mut chars = line.rsplit('\r').next().unwrap_or_default().chars();
    let mut out = String::new();
    while let Some(c) = chars.next() {
        if c != '\x1b' {
            out.push(c);
        } else if chars.next() == Some('[') {
            // A CSI sequence ends at its first byte in @..~.
            for c in chars.by_ref() {
                if ('@'..='~').contains(&c) {
                    break;
                }
            }
        }
    }
    out
}

/// Copied commands run in the client's own shell, separately from the remote script.
fn local_quote(value: &str) -> String {
    #[cfg(unix)]
    { crate::apps::sh_quote(value) }
    #[cfg(windows)]
    { format!("'{}'", value.replace('\'', "''")) }
}

/// The `.command` line that opens an interactive login on the server running
/// `command` — a literal from `accounts::auth_options`, never typed text.
pub fn terminal_line(target: &Target, command: &str) -> String {
    use crate::apps::sh_quote;
    let windows = WINDOWS_HOSTS.lock().unwrap_or_else(|e| e.into_inner()).contains(&target.line());
    let remote = if windows { powershell_remote(&format!("{WINDOWS_PATH}& {command}")) }
        else { format!("sh -c {}", sh_quote(&format!("PATH=\"{AGENT_DIRS}:$PATH\"; exec {command}"))) };
    let mut line = String::from("ssh -t");
    for arg in target.args() {
        line.push(' ');
        line.push_str(&local_quote(&arg));
    }
    line.push(' ');
    line.push_str(&local_quote(&remote));
    line
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Against a real server: `CARBON_SSH_TEST=user@host` and something listening
    /// on `CARBON_SSH_TEST_PORT` there.
    #[tokio::test]
    #[ignore]
    async fn forwards_a_real_dev_server() {
        let target = parse(&std::env::var("CARBON_SSH_TEST").unwrap()).unwrap();
        let remote: u16 = std::env::var("CARBON_SSH_TEST_PORT").unwrap().parse().unwrap();
        let mut forward = forward(&target, remote).await.unwrap();
        let body = crate::http().get(format!("http://localhost:{}/", forward.port)).send().await.unwrap().text().await.unwrap();
        assert!(!body.is_empty());
        assert!(forward.alive());
        println!("forwarded {remote} to localhost:{}: {} bytes", forward.port, body.len());
    }

    #[test]
    fn reads_the_line_a_reader_types() {
        let t = |dest: &str, port| Target { dest: dest.into(), port };
        assert_eq!(parse("ssh root@1.2.3.4").unwrap(), t("root@1.2.3.4", None));
        assert_eq!(parse("  root@1.2.3.4 ").unwrap(), t("root@1.2.3.4", None));
        assert_eq!(parse("ssh -p 2222 me@box").unwrap(), t("me@box", Some(2222)));
        assert_eq!(parse("ssh -p2222 vps").unwrap(), t("vps", Some(2222)));
        assert_eq!(parse("ssh vps -p 22").unwrap(), t("vps", Some(22)));
        assert!(parse("ssh -i key me@box").unwrap_err().contains("~/.ssh/config"));
        assert!(parse("ssh -oProxyCommand=x box").is_err());
        assert!(parse("ssh a b").is_err());
        assert!(parse("ssh").is_err());
        assert!(parse("ssh -p nope box").is_err());
        assert!(parse("ssh box;rm").is_err());
    }

    #[test]
    fn names_the_line_back() {
        assert_eq!(parse("ssh -p 2222 me@box").unwrap().line(), "ssh -p 2222 me@box");
        #[cfg(unix)]
        assert_eq!(parse("me@box").unwrap().copy_id(), "ssh-copy-id me@box");
        #[cfg(windows)]
        assert!(parse("me@box").unwrap().copy_id().contains("Get-Content"));
    }

    #[test]
    fn windows_setup_uses_native_tools_and_fits_the_login_shell() {
        let ids = |windows| setup_tools(windows).into_iter().map(|t| t.0).collect::<Vec<_>>();
        assert!(ids(true).contains(&"ffmpeg"));
        assert!(!ids(true).contains(&"fx"));
        assert!(ids(false).contains(&"fx"));
        let connect = powershell_remote(&format!("{WINDOWS_PATH}{WINDOWS_SCRIPT}"));
        assert!(connect.len() < 8100);
    }

    #[test]
    fn windows_setup_checksums_and_sends_the_complete_file() {
        use std::io::Read;
        let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        std::fs::create_dir(&dir).unwrap();
        let path = dir.join("Carbon_0.0.0_x64-setup.exe");
        let mut bytes = vec![0x80; 70000];
        std::fs::write(&path, &bytes).unwrap();
        assert!(windows_upload(path.clone()).is_err());
        bytes[..2].copy_from_slice(b"MZ");
        std::fs::write(&path, &bytes).unwrap();
        let (mut file, script) = windows_upload(path).unwrap();
        assert!(script.contains("89c2399bbfa437e14af148c7c064ef990855ed786f9f45e839741595755bbcca"));
        assert!(powershell_remote(&script).len() < 8100);
        let mut sent = Vec::new();
        file.read_to_end(&mut sent).unwrap();
        drop(file);
        std::fs::remove_dir_all(&dir).unwrap();
        assert_eq!(sent, bytes);
    }

    #[test]
    fn windows_scripts_preserve_unicode_and_quotes() {
        use base64::Engine;
        let source = "Write-Output 'C:\\Users\\André Test'";
        let command = powershell_remote(source);
        let encoded = command.split_whitespace().last().unwrap();
        let bytes = base64::engine::general_purpose::STANDARD.decode(encoded).unwrap();
        let wide: Vec<u16> = bytes.chunks_exact(2).map(|p| u16::from_le_bytes([p[0], p[1]])).collect();
        assert!(String::from_utf16(&wide).unwrap().ends_with(source));
        assert!(!encoded.contains(['\'', '"', ' ', ';']));
    }

    /// The script is single-quoted whole for the reader's login shell, which
    /// may be fish: a quote ends it early, a backslash means something there.
    #[test]
    fn script_survives_the_outer_quotes() {
        assert!(!SCRIPT.contains('\''));
        assert!(!SCRIPT.contains('\\'));
        assert!(!MAC_SETUP_CHECK.contains(['\'', '\\']));
    }

    #[cfg(unix)]
    #[test]
    fn standalone_mac_setup_requires_a_desktop_login_and_no_app() {
        let home = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        std::fs::create_dir(&home).unwrap();
        let check = MAC_SETUP_CHECK.replace(" /Applications/Carbon.app ", " \"$HOME/system/Applications/Carbon.app\" ");
        let script = format!(r#"
            uname() {{ echo "$TEST_OS"; }}
            launchctl() {{ test "$LOGGED_IN" = yes; }}
            {check}
            echo ready
        "#);
        let run = |os: &str, login: &str| {
            std::process::Command::new("/bin/sh").args(["-c", &script])
                .env("HOME", &home).env("TEST_OS", os).env("LOGGED_IN", login)
                .output().unwrap()
        };
        assert!(run("Linux", "no").status.success());
        assert!(run("Darwin", "yes").status.success());
        let logged_out = run("Darwin", "no");
        assert!(!logged_out.status.success());
        assert!(String::from_utf8_lossy(&logged_out.stdout).contains("Log in"));
        std::fs::create_dir_all(home.join("Applications/Carbon.app")).unwrap();
        let owned = run("Darwin", "yes");
        std::fs::remove_dir_all(&home).unwrap();
        assert!(!owned.status.success());
        assert!(String::from_utf8_lossy(&owned.stdout).contains("app manages"));
    }

    #[tokio::test]
    async fn sorts_ssh_failures() {
        let target = parse("me@box").unwrap();
        let denied = classify("me@box: Permission denied (publickey,password).\n", &target).await;
        assert!(denied.permanent);
        assert_eq!(denied.fix, Some(Fix::Copy { command: target.copy_id() }));
        let offline = classify("ssh: connect to host box port 22: Operation timed out\n", &target).await;
        assert!(!offline.permanent);
        assert!(offline.message.ends_with("Operation timed out"));
    }

    #[test]
    fn reads_terminal_output_as_text() {
        assert_eq!(plain("\x1b[32m◇\x1b[0m  Done\n"), "◇  Done");
        assert_eq!(plain("  10%\r 50%\r100%  \r\n"), "100%");
        assert_eq!(plain("\x1b[?25lhi\x1b[?25h"), "hi");
    }

    #[test]
    fn picks_the_key_ssh_will_check() {
        let keys = [("ssh-rsa", "R"), ("ecdsa-sha2-nistp256", "E"), ("ssh-ed25519", "D")];
        let algs = |list: &str| list.split(',').map(str::to_string).collect::<Vec<_>>();
        let default = algs("ssh-ed25519-cert-v01@openssh.com,ssh-ed25519,ecdsa-sha2-nistp256,rsa-sha2-512");
        assert_eq!(pick_key(&default, &keys), Some(("ssh-ed25519", "D")));
        assert_eq!(pick_key(&algs("ecdsa-sha2-nistp256"), &keys), Some(("ecdsa-sha2-nistp256", "E")));
        assert_eq!(pick_key(&algs("rsa-sha2-256"), &keys), Some(("ssh-rsa", "R")));
        assert_eq!(pick_key(&algs("sk-ssh-ed25519@openssh.com"), &keys), None);
    }

    #[test]
    fn known_hosts_paths_keep_spaces_in_user_profiles() {
        assert_eq!(first_known_hosts_path(r"C:\Users\André Test\.ssh\known_hosts C:\Users\André Test\.ssh\known_hosts2"), r"C:\Users\André Test\.ssh\known_hosts");
        assert_eq!(first_known_hosts_path("/Users/André Test/.ssh/known_hosts /Users/André Test/.ssh/known_hosts2"), "/Users/André Test/.ssh/known_hosts");
        assert_eq!(first_known_hosts_path("~/.ssh/known_hosts ~/.ssh/known_hosts2"), "~/.ssh/known_hosts");
    }

    #[test]
    fn files_keys_the_way_ssh_does() {
        let r = |port, alias: Option<&str>| Resolved {
            hostname: "1.2.3.4".into(),
            port,
            alias: alias.map(str::to_string),
            known_hosts: PathBuf::new(),
            algorithms: Vec::new(),
            proxied: false,
        };
        assert_eq!(r(22, None).known_as(), "1.2.3.4");
        assert_eq!(r(2222, None).known_as(), "[1.2.3.4]:2222");
        assert_eq!(r(22, Some("vps")).known_as(), "vps");
    }

    /// `CARBON_TEST_SSH="ssh root@host" cargo test ssh::tests::opens_a_live_tunnel -- --ignored`
    #[tokio::test]
    #[ignore]
    async fn opens_a_live_tunnel() {
        let target = parse(&std::env::var("CARBON_TEST_SSH").expect("CARBON_TEST_SSH")).unwrap();
        let stages = Mutex::new(Vec::new());
        let tunnel = open(&target, |s| stages.lock().unwrap().push(s)).await.map_err(|f| f.message).unwrap();
        assert_eq!(tunnel.token.len(), 64);
        assert_eq!(stages.lock().unwrap()[..2], [Stage::Connecting, Stage::Finding]);
        tokio::net::TcpStream::connect(("127.0.0.1", tunnel.port)).await.expect("forwarded port answers");
    }

    /// A Linux login with no Carbon on it, which this installs: `CARBON_TEST_INSTALL="ssh me@host"`,
    /// and `CARBON_TEST_PICKS="git,gh"` for what else to install.
    #[tokio::test]
    #[ignore]
    async fn installs_on_a_live_server() {
        let target = parse(&std::env::var("CARBON_TEST_INSTALL").expect("CARBON_TEST_INSTALL")).unwrap();
        let fix = open(&target, |_| {}).await.err().and_then(|f| f.fix);
        assert_eq!(fix, Some(Fix::Install), "Carbon is already there");
        let survey = survey(&target).await.map_err(|f| f.message).unwrap();
        println!("{survey:#?}");
        assert_eq!(survey.os, "Linux");
        let picks: Vec<String> = std::env::var("CARBON_TEST_PICKS")
            .map(|p| p.split(',').filter(|s| !s.is_empty()).map(str::to_string).collect())
            .unwrap_or_default();
        install(&target, &picks, || None, |line| println!("| {line}")).await.map_err(|f| f.message).unwrap();
        let tunnel = open(&target, |_| {}).await.map_err(|f| f.message).unwrap();
        assert_eq!(tunnel.token.len(), 64);
    }

    /// A host `known_hosts` does not list yet — the VPS by a nip.io name works:
    /// `CARBON_TEST_SSH_NEW="root@1.2.3.4.nip.io"`. Removes the key it wrote.
    #[tokio::test]
    #[ignore]
    async fn trusts_a_live_host() {
        let target = parse(&std::env::var("CARBON_TEST_SSH_NEW").expect("CARBON_TEST_SSH_NEW")).unwrap();
        let fix = open(&target, |_| {}).await.err().and_then(|f| f.fix);
        let Some(Fix::TrustHost { fingerprint, .. }) = fix else { panic!("not an unknown host: {fix:?}") };
        assert!(trust(&target, "SHA256:not-it").await.unwrap_err().contains("different key"));
        trust(&target, &fingerprint).await.unwrap();
        let opened = open(&target, |_| {}).await;
        let name = resolve(&target).await.unwrap().known_as();
        Command::new(tool("ssh-keygen")).args(["-R", &name]).output().await.unwrap();
        assert!(opened.is_ok(), "{:?}", opened.err().map(|f| f.message));
    }

    /// The Sign in line, run with `--version` in place of a login so it ends.
    #[tokio::test]
    #[ignore]
    #[cfg(unix)]
    async fn a_live_terminal_line_finds_agents() {
        let target = parse(&std::env::var("CARBON_TEST_SSH").expect("CARBON_TEST_SSH")).unwrap();
        for agent in ["claude", "codex", "pi", "fx", "grok"] {
            let line = terminal_line(&target, &format!("{agent} --version"));
            let out = Command::new("/bin/sh").args(["-c", &line]).stdin(Stdio::null()).output().await.unwrap();
            println!("{agent}: {} {}", out.status, String::from_utf8_lossy(&out.stdout).trim());
        }
    }

    /// Prints what each line in `CARBON_TEST_SSH_FAILS` (`;`-separated) fails with.
    #[tokio::test]
    #[ignore]
    async fn says_why_live_lines_fail() {
        for line in std::env::var("CARBON_TEST_SSH_FAILS").expect("CARBON_TEST_SSH_FAILS").split(';') {
            match open(&parse(line).unwrap(), |_| {}).await {
                Ok(_) => println!("{line}\n  connected"),
                Err(f) => println!("{line}\n  {} | permanent={} | {:?}", f.message, f.permanent, f.fix),
            }
        }
    }

    #[test]
    fn a_terminal_login_finds_the_agent() {
        let line = terminal_line(&parse("ssh -p 2222 me@box").unwrap(), "claude auth login");
        assert!(line.starts_with("ssh -t '-p' '2222' '--' 'me@box' "), "{line}");
        assert!(line.contains("exec claude auth login"), "{line}");
    }
}
