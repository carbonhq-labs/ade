//! Finding the `claude` binary when the app wasn't launched from a shell.
//!
//! A bundled `.app` started from Finder or the Dock inherits `launchd`'s
//! environment, not the user's. On macOS that means a `PATH` of roughly
//! `/usr/bin:/bin:/usr/sbin:/sbin` — none of which holds `claude`, which
//! installs to `~/.local/bin` or a node version manager's bin directory. So
//! `Command::new("claude")` resolves under `pnpm tauri dev` and fails from the
//! bundle, which is the same binary behaving differently by how it was started.
//!
//! Resolved once into a `OnceCell` and reused: the login-shell probe below costs
//! real time (a shell reading the user's whole rc chain), and the answer can't
//! change while the app runs.

use crate::harness::Harness;
use std::ffi::OsString;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{OnceLock, RwLock};
use tokio::process::Command;
use tokio::sync::OnceCell;

static CLAUDE_PATH: OnceCell<PathBuf> = OnceCell::const_new();
/// Not a `OnceCell` like the two beside it, because this one caches an
/// *absence* and that absence is what the reader is being asked to fix — see
/// [`forget_gh`].
static GH_PATH: RwLock<Option<Option<PathBuf>>> = RwLock::new(None);
/// Bumped by every [`forget_gh`], so a probe already running when the reader
/// installed `gh` cannot put its own miss back over the answer.
static GH_GENERATION: AtomicU64 = AtomicU64::new(0);
static CODEX_PATH: OnceCell<PathBuf> = OnceCell::const_new();

/// The `codex` shipped inside the ChatGPT desktop app.
///
/// Tried after every ordinary location, never before: it is an implementation
/// detail of somebody else's bundle and Apple may move or drop it. But on a
/// machine with that app and no separate install it is the only `codex` there
/// is, and telling a reader who plainly has Codex that we cannot find it is the
/// worse answer of the two.
pub(crate) const CHATGPT_APP_CODEX: &str = "/Applications/ChatGPT.app/Contents/Resources/codex";

/// The absolute path to `claude`, or the bare name as a last resort.
///
/// Falling back to `"claude"` rather than erroring keeps the failure where it
/// already was — a spawn error naming the binary — instead of turning a
/// resolvable-by-PATH case we didn't predict into a hard stop.
pub async fn claude() -> PathBuf {
    cached(&CLAUDE_PATH, or_bare("claude")).await
}

/// The slot's answer, or `resolve`'s, kept for the life of the process.
///
/// A caller arriving mid-resolve waits on it rather than starting its own:
/// launch asks for every agent from several places at once, and a miss ends in
/// a login shell.
async fn cached<T: Clone>(slot: &'static OnceCell<T>, resolve: impl Future<Output = T>) -> T {
    slot.get_or_init(|| resolve).await.clone()
}

/// Binaries ACP agents launch through, keyed by name — one slot per agent would
/// be a static per registry entry. A miss is cached too, until
/// [`forget_acp_agents`].
static ACP_PATHS: std::sync::LazyLock<
    std::sync::Mutex<std::collections::HashMap<String, std::sync::Arc<OnceCell<Option<PathBuf>>>>>,
> = std::sync::LazyLock::new(Default::default);

/// The absolute path to an ACP agent's binary (or `npx`/`uvx`), or the bare
/// name where it cannot be found.
pub async fn acp_agent(bin: &str) -> PathBuf {
    acp_agent_path(bin)
        .await
        .unwrap_or_else(|| PathBuf::from(bin))
}

/// Uses the launch resolver so a shell-only install is also ready in Settings.
pub async fn acp_agent_found(bin: &str) -> bool {
    acp_agent_path(bin).await.is_some()
}

/// Honors a custom agent's PATH before the same resolver used by registry agents.
pub async fn resolve_acp_agent(bin: &str, custom_path: Option<&str>) -> Option<PathBuf> {
    if !Path::new(bin).is_absolute() {
        if let Some(path) = custom_path {
            if let Some(found) = std::env::split_paths(path)
                .filter(|dir| dir.is_absolute())
                .find_map(|dir| executable_in(&dir, bin))
            {
                return Some(found);
            }
        }
    }
    acp_agent_path(bin).await
}

async fn acp_agent_path(bin: &str) -> Option<PathBuf> {
    if bin.is_empty() {
        return None;
    }
    let slot = ACP_PATHS
        .lock()
        .unwrap()
        .entry(bin.to_string())
        .or_default()
        .clone();
    slot.get_or_init(|| async {
        if Path::new(bin).is_absolute() {
            return executable_at(Path::new(bin));
        }
        resolve(bin).await
    })
    .await
    .clone()
}

/// Drops every cached ACP answer, so an agent installed while Carbon runs is
/// found on the next look.
pub fn forget_acp_agents() {
    ACP_PATHS.lock().unwrap().clear();
    LOGIN_PATH_STALE.store(true, Ordering::Release);
}

/// Resolves `name`, or the bare name for [`claude`]'s reason.
async fn or_bare(name: &str) -> PathBuf {
    resolve(name).await.unwrap_or_else(|| PathBuf::from(name))
}

/// The absolute path to `gh`, or `None` where it isn't installed.
///
/// `None` rather than a bare-name fallback, unlike [`claude`]: `gh` is optional
/// here, and the caller turns a missing one into a line telling the reader to
/// install it. A spawn error naming the binary would be the same fact worded as
/// a crash.
///
/// The absence is cached too — the probe below costs a login shell and the PR
/// panel asks on every session — but unlike every other answer here it can be
/// thrown away, since [`forget_gh`] is how a reader who has just installed `gh`
/// gets an answer without restarting the app.
pub async fn gh() -> Option<PathBuf> {
    // Cloned out and the guard dropped before the probe: `resolve` awaits, and
    // a std guard must not be held across one.
    let cached = GH_PATH.read().unwrap().clone();
    if let Some(hit) = cached {
        return hit;
    }

    // Read before the probe, compared after it — the same bargain the issue
    // caches make with their own generation. A probe that started before
    // [`forget_gh`] is answering a question about the machine as it was, and
    // the reader has since installed the very binary it did not find: publish
    // it and the recheck they just made is undone by a read older than it.
    let generation = GH_GENERATION.load(Ordering::Acquire);
    let found = resolve("gh").await;

    // Resolved outside the lock: `resolve` spawns a login shell, and holding a
    // write guard across it would park every other caller behind it.
    let mut slot = GH_PATH.write().unwrap();
    if GH_GENERATION.load(Ordering::Acquire) == generation {
        *slot = Some(found.clone());
    }
    // Answered either way. The caller asked before the forget and this is the
    // honest answer to *their* question; only the cache has to refuse it.
    found
}

/// Forgets where `gh` is, so the next [`gh`] call probes again.
///
/// The PR panel's recheck button is the only caller: without it, installing the
/// CLI the panel just asked for changes nothing until the app is restarted, and
/// nothing on screen would say so.
///
/// Bumping under the same lock the value is written through is what makes the
/// refusal above stick: a probe cannot slip between the clear and the bump and
/// come back looking current.
pub fn forget_gh() {
    let mut slot = GH_PATH.write().unwrap();
    *slot = None;
    GH_GENERATION.fetch_add(1, Ordering::Release);
    LOGIN_PATH_STALE.store(true, Ordering::Release);
}

/// The absolute path to a `codex` that can actually speak app-server.
///
/// Unlike [`claude`], finding *a* binary is not enough. Verified against a real
/// machine: an old `codex-cli 0.29.0` sitting in an nvm bin directory has no
/// `app-server` subcommand at all, so `codex app-server` is forwarded to the
/// interactive CLI as a *prompt*. It then writes terminal escape sequences to
/// stdout and never answers, which reaches the reader as a handshake timeout
/// thirty seconds later — a failure that names the wrong thing entirely and
/// looks like a broken protocol rather than a stale install.
///
/// So each candidate is asked what it can do before it is chosen, and the first
/// that lists `app-server` wins. One `--help` per candidate, once per process.
///
/// Falls back to the bare name like [`claude`] rather than answering `None`
/// like [`gh`]: a Codex session is one the reader picked, so a spawn error
/// naming the binary is the honest failure.
pub async fn codex() -> PathBuf {
    cached(&CODEX_PATH, resolve_codex()).await
}

async fn resolve_codex() -> PathBuf {
    for candidate in [search_path("codex"), search_known_dirs("codex")]
        .into_iter()
        .flatten()
    {
        if is_executable(&candidate) && speaks_app_server(&candidate).await {
            return candidate;
        }
    }
    // Only asked once the cheap candidates have failed, since it costs a login
    // shell where nothing else here has needed one.
    let late = login_shell_which("codex").await;
    // Last, because it belongs to somebody else's bundle — but present, because
    // on a machine with the ChatGPT app and no separate install it is the only
    // Codex there is.
    for candidate in late.into_iter().chain(chatgpt_codex()) {
        if is_executable(&candidate) && speaks_app_server(&candidate).await {
            return candidate;
        }
    }

    PathBuf::from("codex")
}

static PI_PATH: OnceCell<PathBuf> = OnceCell::const_new();

/// Where `pi` is, or the bare name as a last resort — [`claude`]'s shape, and
/// for its reason.
///
/// **There is no version floor here, and one is coming.** pi below 0.80.6 does
/// not send `agent_settled`, which is the only line that closes a turn — so a
/// turn opens and never ends, the session sits `in_progress` forever with the
/// transcript complete on screen, and that reads as Carbon being broken.
///
/// It is deliberately not a version compare. A number is a proxy for the
/// question actually worth asking, which is whether *this* pi answers the
/// commands Carbon drives it with — and the model probe already has to spawn
/// `pi --mode rpc` and ask, so the real check costs nothing extra there and a
/// constant here would be a second thing to keep true.
pub async fn pi() -> PathBuf {
    cached(&PI_PATH, or_bare("pi")).await
}

static FX_PATH: OnceCell<PathBuf> = OnceCell::const_new();

/// Where `fx` is, or the bare name as a last resort — [`claude`]'s shape.
/// Vercel's installer puts it in `~/.local/bin`, one of the known dirs.
pub async fn fx() -> PathBuf {
    cached(&FX_PATH, or_bare("fx")).await
}

static GROK_PATH: OnceCell<PathBuf> = OnceCell::const_new();

/// Where `grok` is, or the bare name as a last resort — [`claude`]'s shape.
/// xAI's installer puts it in `~/.local/bin` and symlinks `~/.grok/bin/grok`
/// onto the same binary, so the known-dirs pass finds it before the login
/// shell is ever asked.
pub async fn grok() -> PathBuf {
    cached(&GROK_PATH, or_bare("grok")).await
}

#[cfg(test)]
mod pi_resolution_tests {
    /// Prints what the resolver found rather than asserting about this machine,
    /// so a `pi` that is installed and still not detected can be told apart
    /// from one that is genuinely absent. Ignored by default: the answer is a
    /// property of whoever is running it.
    #[tokio::test]
    #[ignore]
    async fn where_pi_resolves_to() {
        println!("pi -> {}", super::pi().await.display());
        // The mise branch alone, since any earlier hit hides it above.
        let mise = std::env::home_dir()
            .unwrap()
            .join(".local/share/mise/installs");
        println!(
            "mise pi -> {:?}",
            super::find_versioned(&mise, 2, &["bin", "", "pi"], "pi")
        );
    }
}

/// Whether the agent's CLI is installed and usable.
///
/// Read off the resolver's own answer rather than probing again: both cache in
/// a `OnceLock`, absence included, so this costs nothing after the first call —
/// which matters, since a failed resolution is the expensive one (it ends in a
/// login shell reading the whole rc chain).
///
/// **The test is `is_absolute`.** A successful resolution is always an absolute
/// path; the bare-name fallback both resolvers end at is the only relative
/// answer either can give. For Codex that covers the stale binary for free: one
/// with no `app-server` subcommand never satisfies `speaks_app_server`, so it
/// falls through to the bare name exactly like an absent one — and "installed
/// but cannot be driven" is the same answer to the reader as "not installed".
///
/// The cache never invalidates, so a CLI installed while the app runs still
/// reads as missing until restart. That is the same bargain `gh` already makes,
/// and it is why nothing here offers to install anything: the reader is at a
/// terminal by then anyway.
pub async fn agent_available(harness: Harness) -> bool {
    harness.names_a_cli() && agent_installed(harness).await
}

/// Whether the CLI is on this machine, whether or not this build can drive it.
///
/// Split from [`agent_available`] because the two are different questions with
/// different cures, and folding them cost the reader the useful half: a pi that
/// is genuinely missing was reported as "Carbon can't run pi yet", which names no
/// cure, while an installed one was never looked for at all.
pub async fn agent_installed(harness: Harness) -> bool {
    if cfg!(windows) && harness == Harness::Fx {
        return false;
    }
    agent_binary(harness).await.is_absolute()
}

/// The resolved binary, for the callers that need to name it rather than spawn
/// it — the login launcher writes it into a shell script, where the bare name
/// would be looked up under launchd's `PATH` and not found.
///
/// A bare name is the one relative answer any of these resolvers gives, which
/// is what [`agent_installed`] reads to tell a resolved CLI from an absent one.
pub async fn agent_binary(harness: Harness) -> PathBuf {
    match harness {
        Harness::ClaudeCode => claude().await,
        Harness::Codex => codex().await,
        Harness::Pi => pi().await,
        Harness::Fx => fx().await,
        Harness::Grok => grok().await,
        Harness::Vibe => acp_agent("vibe-acp").await,
        // Its catalog recipe's program, resolved. An agent the catalog cannot
        // start answers its own id, which is relative and so reads as missing.
        Harness::Acp(id) => match crate::harness::agents::catalog::launch(id).await {
            Ok(launch) => launch.program,
            Err(_) => PathBuf::from(id),
        },
        // A harness only some other build knows. Its own spelling, which is
        // relative and so reads as "not installed" — the refusal has to happen
        // here rather than by falling back to Claude Code, which would run the
        // wrong agent in somebody's session.
        Harness::Other(name) => PathBuf::from(name),
    }
}

/// Whether this `codex` has an `app-server` subcommand.
///
/// Asked of `--help` rather than parsed out of `--version`, because a version
/// number is a guess about when the subcommand landed and this is the question
/// we actually have. A binary that cannot be run at all answers `false`, which
/// puts it behind the next candidate rather than failing the resolution.
async fn speaks_app_server(bin: &Path) -> bool {
    // The candidate's own dir and a `node` go on `PATH` for the same reason
    // the child's do: an npm codex is a `node` script, and this probe runs
    // before anything is cached for `resolved_bin_dirs` to hand back.
    let extra = bin
        .parent()
        .map(Path::to_path_buf)
        .into_iter()
        .chain(node_dir().cloned())
        .collect();
    let Ok(output) = command(bin)
        .arg("--help")
        .env("PATH", child_path(extra))
        .output()
        .await
    else {
        return false;
    };

    String::from_utf8_lossy(&output.stdout).contains("app-server")
}

/// The `carbon` the reader's own shell runs, which a CLI installed with
/// `CARBON_INSTALL_DIR` can put ahead of the app's copy in `~/.local/bin`.
pub async fn shell_carbon() -> Option<PathBuf> {
    login_shell_which("carbon").await
}

/// Looks for `bin` on the inherited `PATH`, then in the usual install
/// locations, then by asking a login shell. Ordered by cost: the first two are
/// filesystem checks, the last spawns a shell that reads the user's rc files.
pub(crate) async fn resolve(bin: &str) -> Option<PathBuf> {
    if let Some(path) = search_path(bin) {
        return Some(path);
    }

    if let Some(path) = search_known_dirs(bin) {
        return Some(path);
    }

    login_shell_which(bin).await
}

/// Walks the `PATH` this process actually inherited. Covers `tauri dev` and any
/// launch from a terminal, where nothing further is needed.
fn search_path(bin: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path)
        .filter(|dir| dir.is_absolute())
        .find_map(|dir| executable_in(&dir, bin))
}

/// Where a user-installed CLI tends to land.
#[cfg(not(windows))]
fn known_dirs() -> Vec<PathBuf> {
    let Some(home) = std::env::home_dir() else {
        return Vec::new();
    };

    vec![
        home.join(".local/bin"),
        home.join(".claude/local"),
        home.join(".bun/bin"),
        home.join(".npm-global/bin"),
        // Managers whose shims run on their own, found by absolute path. asdf's
        // and mise's do not — one is a script calling `asdf`, the other refuses
        // a tool pinned in no config — so those are globbed by install below.
        home.join(".volta/bin"),
        // pnpm 11 moved global bins into `bin` under PNPM_HOME; older ones
        // sit flat in it. `pnpm setup` exports PNPM_HOME from `.zshrc`, which
        // the login-shell fallback never reads, so both have to be here.
        home.join("Library/pnpm/bin"),
        home.join("Library/pnpm"),
        home.join(".local/share/pnpm/bin"),
        home.join(".local/share/pnpm"),
        home.join(".yarn/bin"),
        home.join(".n/bin"),
        // Nix keeps binaries in the store; these profile links are how they
        // reach a PATH. The second is home-manager's per-user profile.
        home.join(".nix-profile/bin"),
        PathBuf::from("/etc/profiles/per-user")
            .join(home.file_name().unwrap_or_default())
            .join("bin"),
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/usr/local/bin"),
    ]
}

/// The directory each resolved CLI sits in, for the child's `PATH`.
///
/// An npm-installed CLI is a `#!/usr/bin/env node` script, and under a version
/// manager `node` lives beside it in a per-version `bin` that [`known_dirs`]
/// cannot name. Resolving the script and spawning it under launchd's `PATH`
/// then fails with `env: node: No such file or directory` — so whatever
/// directory a resolver landed in goes back to the child. Only cached answers
/// are read, and every spawn site resolves its own binary before building the
/// `PATH`, so the one it needs is always there.
///
/// A `node` found by the same walk goes with them, since it is not always a
/// sibling: mise's npm backend puts the CLI under `installs/npm-<pkg>` and
/// node under `installs/node`, proto puts globals one dir over from its node.
pub fn resolved_bin_dirs() -> Vec<PathBuf> {
    // Read, never probed: this runs on the spawn path, and `gh`'s slot is the
    // one here that can be empty because nothing has asked yet.
    let gh = GH_PATH.read().unwrap().clone().flatten();
    [
        CLAUDE_PATH.get(),
        CODEX_PATH.get(),
        PI_PATH.get(),
        FX_PATH.get(),
        GROK_PATH.get(),
    ]
    .into_iter()
    .flatten()
    .cloned()
    .chain(gh)
    .filter(|path| path.is_absolute())
    .filter_map(|path| path.parent().map(Path::to_path_buf))
    .chain(node_dir().cloned())
    .collect()
}

static NODE_DIR: OnceLock<Option<PathBuf>> = OnceLock::new();

/// The `bin` holding a `node`, looked for exactly as the CLIs are but with no
/// shell probe — a `node` only the shell knows about is one the child would
/// see anyway if the shell's `PATH` were inherited, and it is not.
fn node_dir() -> Option<&'static PathBuf> {
    NODE_DIR
        .get_or_init(|| {
            search_path("node")
                .or_else(|| search_known_dirs("node"))
                .and_then(|node| node.parent().map(Path::to_path_buf))
        })
        .as_ref()
}

/// The `PATH` for a child this app spawns: the inherited one, then `extra`,
/// then [`known_dirs`] — each once. `extra` ahead of the fixed list, since a
/// CLI resolved out of a version manager wants *its* sibling `node`, not
/// whichever shim `~/.volta/bin` or `~/.n/bin` happens to hold.
pub fn child_path(extra: Vec<PathBuf>) -> String {
    let inherited = std::env::var_os("PATH").unwrap_or_default();
    let mut dirs = extra;
    #[cfg(windows)]
    if let Ok(slot) = LOGIN_PATH.try_lock() {
        if let Some(Some(path)) = slot.as_ref() {
            dirs.extend(std::env::split_paths(path).filter(|dir| dir.is_absolute()));
        }
    }
    dirs.extend(known_dirs());
    with_dirs(&inherited, dirs)
}

/// `inherited` with each of `extra` appended once, in order.
fn with_dirs(inherited: &std::ffi::OsStr, extra: Vec<PathBuf>) -> String {
    let mut dirs: Vec<PathBuf> = std::env::split_paths(inherited).collect();

    for dir in extra {
        if !dirs.contains(&dir) {
            dirs.push(dir);
        }
    }

    std::env::join_paths(dirs)
        .map(|joined| joined.to_string_lossy().into_owned())
        .unwrap_or_else(|_| inherited.to_string_lossy().into_owned())
}

/// The directories `claude` actually installs to, checked directly so the
/// common bundle launch never pays for a shell spawn. Not exhaustive by design
/// — [`login_shell_which`] is the general answer, this is the fast path.
#[cfg(not(windows))]
fn search_known_dirs(bin: &str) -> Option<PathBuf> {
    let home = std::env::home_dir()?;
    let candidates = known_dirs();

    if let Some(found) = candidates
        .iter()
        .filter(|dir| dir.is_absolute())
        .find_map(|dir| executable_in(&dir, bin))
    {
        return Some(found);
    }

    // Version managers keep one directory per installed version, so the path
    // depends on which is current — glob the versions rather than guess one.
    // Each row: the root, how many directory levels sit between it and a
    // version, and where the binary lives relative to that version.
    let versioned: [(PathBuf, usize, &[&str]); 7] = [
        (home.join(".nvm/versions/node"), 1, &["bin"]),
        (home.join(".nodenv/versions"), 1, &["bin"]),
        (
            home.join("Library/Application Support/fnm/node-versions"),
            1,
            &["installation/bin"],
        ),
        (
            home.join(".local/share/fnm/node-versions"),
            1,
            &["installation/bin"],
        ),
        // installs/<tool>/<version>/bin — `<tool>` is `nodejs` for an `npm -g`
        // under an asdf node, or the plugin's own name.
        (home.join(".asdf/installs"), 2, &["bin"]),
        // tools/<tool>/<version>/bin; an `npm -g` under a proto node lands in
        // tools/node/globals/bin, which the same walk reaches.
        (home.join(".proto/tools"), 2, &["bin"]),
        // Same shape, but mise unpacks a release as it ships, so the binary
        // sits wherever the archive put it: `bin`, the version root, or one
        // level in under the tool's name (`installs/pi/latest/pi/pi`). Globbed
        // across every tool rather than `installs/<bin>`, since a CLI lands
        // under `node` (npm -g), its registry name (`claude`, `claude-code`,
        // `codex`) or `npm-<package>` depending on how it was asked for.
        (
            home.join(".local/share/mise/installs"),
            2,
            &["bin", "", bin],
        ),
    ];
    versioned
        .iter()
        .find_map(|(root, depth, layouts)| find_versioned(root, *depth, layouts, bin))
}

/// Looks for `bin` under every directory `depth` levels below `root`, trying
/// each layout as a path relative to it. A missing `root` is ordinary rather
/// than an error — most machines have at most one of these managers.
///
/// Walked in reverse lexical order so `latest` (mise's symlink) outranks any
/// numbered directory.
// ponytail: lexical, so 0.9 beats 0.10 — a semver sort if that ever bites.
fn find_versioned(root: &Path, depth: usize, layouts: &[&str], bin: &str) -> Option<PathBuf> {
    let mut dirs = vec![root.to_path_buf()];
    for _ in 0..depth {
        dirs = dirs
            .iter()
            .filter_map(|dir| std::fs::read_dir(dir).ok())
            .flatten()
            .flatten()
            .map(|entry| entry.path())
            .collect();
    }
    dirs.sort();
    dirs.into_iter().rev().find_map(|version| {
        layouts
            .iter()
            .find_map(|layout| executable_in(&version.join(layout), bin))
    })
}

/// Looks for `bin` on the user's login-shell `PATH`, which is the only way to
/// see one built by rc files the app never sourced.
async fn login_shell_which(bin: &str) -> Option<PathBuf> {
    // Held across the shell, so callers arriving mid-read wait for it.
    let mut slot = LOGIN_PATH.lock().await;
    if LOGIN_PATH_STALE.swap(false, Ordering::AcqRel) {
        *slot = None;
    }
    if slot.is_none() {
        *slot = Some(login_shell_path().await);
    }
    let path = slot.as_ref()?.as_ref()?;
    std::env::split_paths(path)
        .filter(|dir| dir.is_absolute())
        .find_map(|dir| executable_in(&dir, bin))
}

/// The login shell's `PATH`, read once for every binary. A shell per binary
/// was several of them from a Dock launch, each reading the whole rc chain.
static LOGIN_PATH: tokio::sync::Mutex<Option<Option<OsString>>> =
    tokio::sync::Mutex::const_new(None);
/// Set by [`forget_gh`]: an install that also added its directory to the
/// reader's rc files is only found by reading the `PATH` again.
static LOGIN_PATH_STALE: AtomicBool = AtomicBool::new(false);

/// `-l` matters more than it looks: without it zsh reads `.zshrc` only, and a
/// `PATH` exported from `.zprofile` — where the installers write it — stays
/// invisible.
#[cfg(not(windows))]
async fn login_shell_path() -> Option<OsString> {
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".to_string());

    let output = Command::new(shell)
        // Behind a marker, since an rc file is free to print on its own.
        // `printenv` rather than `$PATH`, which fish expands as a list, and by
        // absolute path, since the `PATH` being read need not hold it.
        .args(["-l", "-c", "echo __CARBON_PATH__; /usr/bin/printenv PATH"])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .await
        .ok()?;

    if !output.status.success() {
        return None;
    }

    let out = String::from_utf8(output.stdout).ok()?;
    let (_, path) = out.rsplit_once("__CARBON_PATH__\n")?;
    Some(path.trim_end().into())
}

/// Prevents a macOS bundle path from becoming a Windows rooted-path candidate.
fn chatgpt_codex() -> Option<PathBuf> {
    cfg!(target_os = "macos").then(|| PathBuf::from(CHATGPT_APP_CODEX))
}

/// Keeps npm launchers out of cmd.exe and prevents background probes flashing a console.
pub fn command(bin: impl AsRef<std::ffi::OsStr>) -> Command {
    let bin = Path::new(bin.as_ref());
    #[cfg(windows)]
    {
        let mut command = if let Some(script) = node_shim_script(bin) {
            let node = bin
                .parent()
                .and_then(|dir| executable_in(dir, "node"))
                .or_else(|| search_path("node"))
                .or_else(|| cached_login_binary("node"))
                .or_else(|| search_known_dirs("node"))
                .unwrap_or_else(|| PathBuf::from("node.exe"));
            let mut command = Command::new(node);
            command.arg(script);
            command
        } else {
            // std handles .cmd/.bat through cmd.exe with its batch argument escaping.
            Command::new(bin)
        };
        command.creation_flags(0x08000000); // CREATE_NO_WINDOW
        if std::env::var_os("CLAUDE_CODE_GIT_BASH_PATH").is_none() {
            if let Some(bash) = git_bash() {
                command.env("CLAUDE_CODE_GIT_BASH_PATH", bash);
            }
        }
        command
    }
    #[cfg(not(windows))]
    Command::new(bin)
}

/// Reads a generated Node shim so arguments never pass through cmd.exe.
#[cfg(any(windows, test))]
fn node_shim_script(bin: &Path) -> Option<PathBuf> {
    if !bin.extension()?.eq_ignore_ascii_case("cmd") {
        return None;
    }
    let body = std::fs::read_to_string(bin).ok()?;
    let parent = bin.parent()?;
    for quoted in body.split('"').skip(1).step_by(2) {
        let relative = quoted
            .strip_prefix("%dp0%")
            .or_else(|| quoted.strip_prefix("%~dp0"));
        let Some(relative) = relative else { continue };
        let relative = relative.trim_start_matches(['\\', '/']);
        if ![".js", ".cjs", ".mjs"]
            .iter()
            .any(|ext| relative.ends_with(ext))
        {
            continue;
        }
        let script = parent.join(relative.replace('\\', "/"));
        if script.is_file() {
            return Some(script);
        }
    }
    None
}

fn executable_in(dir: &Path, bin: &str) -> Option<PathBuf> {
    executable_at(&dir.join(bin))
}

/// Windows package managers expose scripts through executable-suffix siblings.
fn executable_at(path: &Path) -> Option<PathBuf> {
    #[cfg(windows)]
    {
        let extensions = std::env::var("PATHEXT").unwrap_or_else(|_| ".COM;.EXE;.BAT;.CMD".into());
        return windows_candidates(path, &extensions)
            .into_iter()
            .find(|p| is_executable(p));
    }
    #[cfg(not(windows))]
    is_executable(path).then(|| path.to_path_buf())
}

/// Limits PATHEXT to formats CreateProcess and the batch launcher can execute.
#[cfg(any(windows, test))]
fn windows_candidates(path: &Path, extensions: &str) -> Vec<PathBuf> {
    let supported = |ext: &str| {
        [".exe", ".com", ".cmd", ".bat"]
            .iter()
            .any(|e| ext.eq_ignore_ascii_case(e))
    };
    if let Some(ext) = path.extension().and_then(|s| s.to_str()) {
        if supported(&format!(".{ext}")) {
            return vec![path.to_path_buf()];
        }
    }
    extensions
        .split(';')
        .filter(|ext| supported(ext))
        .map(|ext| {
            let mut name = path.as_os_str().to_os_string();
            name.push(ext.to_ascii_lowercase());
            PathBuf::from(name)
        })
        .collect()
}

#[cfg(windows)]
fn known_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(home) = std::env::home_dir() {
        dirs.extend(
            [
                ".local/bin",
                ".claude/local",
                ".bun/bin",
                ".npm-global",
                ".volta/bin",
                ".grok/bin",
                "scoop/shims",
                "scoop/apps/git/current/cmd",
            ]
            .map(|dir| home.join(dir)),
        );
    }
    for (variable, suffixes) in [
        ("APPDATA", &["npm", "fnm"][..]),
        (
            "LOCALAPPDATA",
            &[
                "pnpm",
                "pnpm/bin",
                "Volta/bin",
                "Microsoft/WinGet/Links",
                "Programs/Git/cmd",
            ][..],
        ),
        ("ProgramFiles", &["nodejs", "Git/cmd", "GitHub CLI"][..]),
        ("ProgramFiles(x86)", &["Git/cmd"][..]),
    ] {
        if let Some(root) = std::env::var_os(variable) {
            dirs.extend(
                suffixes
                    .iter()
                    .map(|suffix| PathBuf::from(&root).join(suffix)),
            );
        }
    }
    for variable in [
        "PNPM_HOME",
        "NVM_HOME",
        "NVM_SYMLINK",
        "VOLTA_HOME",
        "GROK_BIN_DIR",
        "CARBON_INSTALL_DIR",
    ] {
        if let Some(root) = std::env::var_os(variable) {
            let root = PathBuf::from(root);
            dirs.push(root.join("bin"));
            dirs.push(root);
        }
    }
    dirs
}

/// Finds version-manager installs even when Explorer inherited an older PATH.
#[cfg(windows)]
fn search_known_dirs(bin: &str) -> Option<PathBuf> {
    if let Some(found) = known_dirs().iter().find_map(|dir| executable_in(dir, bin)) {
        return Some(found);
    }
    let mut installs = Vec::new();
    for variable in ["APPDATA", "LOCALAPPDATA"] {
        if let Some(root) = std::env::var_os(variable).map(PathBuf::from) {
            installs.push((
                root.join("fnm/node-versions"),
                1,
                vec!["installation", "installation/bin"],
            ));
            installs.push((root.join("mise/installs"), 2, vec!["bin", "", bin]));
        }
    }
    for variable in ["NVM_HOME", "FNM_DIR"] {
        if let Some(root) = std::env::var_os(variable).map(PathBuf::from) {
            if variable == "NVM_HOME" {
                installs.push((root, 1, vec![""]));
            } else {
                installs.push((
                    root.join("node-versions"),
                    1,
                    vec!["installation", "installation/bin"],
                ));
            }
        }
    }
    for (root, depth, layouts) in installs {
        if let Some(found) = find_versioned(&root, depth, &layouts, bin) {
            return Some(found);
        }
    }
    None
}

/// Reuses the persisted PATH in synchronous spawn code without waiting on a probe.
#[cfg(windows)]
fn cached_login_binary(bin: &str) -> Option<PathBuf> {
    let slot = LOGIN_PATH.try_lock().ok()?;
    let path = slot.as_ref()?.as_ref()?;
    std::env::split_paths(path)
        .filter(|dir| dir.is_absolute())
        .find_map(|dir| executable_in(&dir, bin))
}

/// Discovers native Git Bash without accidentally selecting WSL bash.exe.
#[cfg(windows)]
fn git_bash() -> Option<PathBuf> {
    if let Some(git) = search_path("git")
        .or_else(|| cached_login_binary("git"))
        .or_else(|| search_known_dirs("git"))
    {
        if let Some(root) = git.parent().and_then(Path::parent) {
            for suffix in ["bin/bash.exe", "usr/bin/bash.exe"] {
                let bash = root.join(suffix);
                if bash.is_file() {
                    return Some(bash);
                }
            }
        }
    }
    None
}

/// Reads the persisted Windows PATH after installers changed it while Carbon stayed open.
#[cfg(windows)]
async fn login_shell_path() -> Option<OsString> {
    let shell = PathBuf::from(std::env::var_os("SystemRoot")?)
        .join("System32/WindowsPowerShell/v1.0/powershell.exe");
    let script = "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); [Environment]::ExpandEnvironmentVariables(([Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')))";
    let mut command = Command::new(shell);
    command.creation_flags(0x08000000);
    let output = tokio::time::timeout(
        std::time::Duration::from_secs(10),
        command
            .args([
                "-NoLogo",
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                script,
            ])
            .kill_on_drop(true)
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .output(),
    )
    .await
    .ok()?
    .ok()?;
    output
        .status
        .success()
        .then(|| String::from_utf8_lossy(&output.stdout).trim().into())
}

#[cfg(unix)]
fn is_executable(path: &std::path::Path) -> bool {
    use std::os::unix::fs::PermissionsExt;

    std::fs::metadata(path)
        .map(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
        .unwrap_or(false)
}

#[cfg(not(unix))]
fn is_executable(path: &std::path::Path) -> bool {
    path.is_file()
}

/// The reader's shell. launchd hands its jobs no `SHELL`, so the Mac's
/// background server asks the user database instead.
#[cfg(unix)]
pub(crate) fn login_shell() -> String {
    if let Some(shell) = std::env::var("SHELL").ok().filter(|s| !s.is_empty()) {
        return shell;
    }
    // SAFETY: getpwuid's record is read at once, before any other call could reuse it.
    let from_passwd = unsafe {
        let entry = libc::getpwuid(libc::getuid());
        (!entry.is_null() && !(*entry).pw_shell.is_null())
            .then(|| std::ffi::CStr::from_ptr((*entry).pw_shell).to_string_lossy().into_owned())
    };
    from_passwd.filter(|s| !s.is_empty()).unwrap_or_else(|| "/bin/sh".to_string())
}

#[cfg(windows)]
pub(crate) fn login_shell() -> String {
    crate::local_servers::windows_shell().to_string_lossy().into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_discovery_honors_executable_extensions_without_picking_powershell_scripts() {
        let base = Path::new("Agent With Spaces");
        assert_eq!(
            windows_candidates(base, ".EXE;.PS1;.CMD;.BAT"),
            [
                PathBuf::from("Agent With Spaces.exe"),
                PathBuf::from("Agent With Spaces.cmd"),
                PathBuf::from("Agent With Spaces.bat"),
            ]
        );
        assert_eq!(
            windows_candidates(Path::new("agent.CMD"), ".EXE;.CMD"),
            [PathBuf::from("agent.CMD")]
        );
        assert!(windows_candidates(base, ".PS1;.JS").is_empty());
    }

    #[test]
    fn npm_shims_resolve_the_script_without_shell_expansion() {
        let dir =
            std::env::temp_dir().join(format!("carbon npm ü & space-{}", uuid::Uuid::now_v7()));
        let script = dir.join("node_modules/package/bin/cli.js");
        std::fs::create_dir_all(script.parent().unwrap()).unwrap();
        std::fs::write(&script, "").unwrap();
        let shim = dir.join("agent.cmd");
        for prefix in ["%dp0%", "%~dp0"] {
            std::fs::write(
                &shim,
                format!(
                    r#"@ECHO off
IF EXIST "{prefix}\node.exe" (
  "{prefix}\node.exe" "{prefix}\node_modules\package\bin\cli.js" %*
) ELSE (
  node "{prefix}\node_modules\package\bin\cli.js" %*
)
"#
                ),
            )
            .unwrap();
            assert_eq!(node_shim_script(&shim), Some(script.clone()));
        }
        std::fs::write(&shim, "@echo unrelated.cmd").unwrap();
        assert_eq!(node_shim_script(&shim), None);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn an_npm_shim_round_trips_native_arguments_in_a_unicode_path() {
        if resolve("node").await.is_none() {
            assert!(
                std::env::var_os("GITHUB_ACTIONS").is_none(),
                "Windows CI must find Node.js to test npm agent arguments"
            );
            eprintln!("node not installed; skipping npm runtime check");
            return;
        }
        let dir =
            std::env::temp_dir().join(format!("carbon npm ü & space-{}", uuid::Uuid::now_v7()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            dir.join("cli.js"),
            "console.log(JSON.stringify(process.argv.slice(2)))",
        )
        .unwrap();
        let shim = dir.join("agent.cmd");
        std::fs::write(&shim, "@node \"%~dp0\\cli.js\" %*\r\n").unwrap();
        let output = command(&shim)
            .args([
                "with spaces",
                "a&b",
                "%PATH%",
                "\"quoted\"",
                "日本語",
                "line\nbreak",
            ])
            .output()
            .await
            .unwrap();
        assert!(output.status.success());
        assert_eq!(
            String::from_utf8(output.stdout).unwrap().trim(),
            r#"["with spaces","a&b","%PATH%","\"quoted\"","日本語","line\nbreak"]"#
        );
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn local_fx_stays_unavailable() {
        assert!(!agent_available(Harness::Fx).await);
        assert!(!agent_installed(Harness::Fx).await);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn acp_readiness_and_launch_share_the_answer_until_rechecked() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("carbon-acp-path-{}", uuid::Uuid::now_v7()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("Agent With Spaces");
        let command = path.to_str().unwrap();
        assert!(!acp_agent_found(command).await);
        std::fs::write(&path, "#!/bin/sh\n").unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700)).unwrap();
        assert!(!acp_agent_found(command).await);
        forget_acp_agents();
        assert!(acp_agent_found(command).await);
        assert_eq!(acp_agent(command).await, path);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn an_acp_custom_path_takes_precedence_over_the_global_command() {
        use std::os::unix::fs::PermissionsExt;
        let dir =
            std::env::temp_dir().join(format!("carbon-acp-custom-path-{}", uuid::Uuid::now_v7()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("sh");
        std::fs::write(&path, "#!/bin/sh\n").unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700)).unwrap();
        assert_eq!(resolve_acp_agent("sh", dir.to_str()).await, Some(path));
        let global = resolve_acp_agent("sh", None).await.unwrap();
        assert!(!global.starts_with(&dir));
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// The resolver must agree with the shell about where `claude` is. Skipped
    /// rather than failed where it isn't installed, so CI without the CLI stays
    /// green.
    #[tokio::test]
    async fn finds_the_claude_binary() {
        let Some(found) = resolve("claude").await else {
            eprintln!("claude not installed; skipping");
            return;
        };

        assert!(found.is_absolute(), "got a bare name: {found:?}");
        assert!(is_executable(&found));
    }

    /// A name that exists nowhere must resolve to nothing rather than to a
    /// path that fails only at spawn time.
    #[tokio::test]
    async fn a_missing_binary_resolves_to_none() {
        assert!(resolve("carbon-definitely-not-a-real-binary")
            .await
            .is_none());
    }

    /// The marker is what separates the `PATH` from anything an rc file
    /// prints, so a parse that lost it would find nothing through this path.
    #[cfg(unix)]
    #[tokio::test]
    async fn the_login_shell_path_finds_a_binary() {
        assert!(login_shell_which("sh")
            .await
            .is_some_and(|p| p.is_absolute()));
    }

    /// mise's nesting is the layout that went missing: `installs/<tool>/<v>/`
    /// with the binary one level further in under the tool's own name.
    #[cfg(unix)]
    #[test]
    fn finds_a_binary_nested_under_a_version_dir() {
        let root = std::env::temp_dir().join("carbon-binpath-versioned-test");
        let _ = std::fs::remove_dir_all(&root);
        let place = |rel: &str| {
            let bin = root.join(rel);
            std::fs::create_dir_all(bin.parent().unwrap()).unwrap();
            std::fs::write(&bin, "").unwrap();
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).unwrap();
            }
            bin
        };
        let _numbered = place("pi/0.84.4/pi/pi");
        let latest = place("pi/latest/pi/pi");
        let under_node = place("node/22.0.0/bin/claude");

        let layouts: &[&str] = &["bin", "", "pi"];
        assert_eq!(find_versioned(&root, 2, layouts, "pi"), Some(latest));
        assert_eq!(
            find_versioned(&root, 2, &["bin"], "claude"),
            Some(under_node)
        );
        assert_eq!(find_versioned(&root, 2, &["bin"], "pi"), None);
        assert_eq!(find_versioned(&root.join("nope"), 2, layouts, "pi"), None);

        std::fs::remove_dir_all(&root).unwrap();
    }

    /// launchd's `PATH` plus a CLI resolved out of a version manager's bin:
    /// that bin must be on the child's `PATH` — or the script's `env node`
    /// finds nothing — and ahead of the fixed list, or a `node` shim there
    /// wins over the sibling the CLI was installed against. Each dir once.
    #[cfg(unix)]
    #[test]
    fn a_resolved_bin_dir_comes_after_inherited_and_before_known() {
        let launchd = std::ffi::OsStr::new("/usr/bin:/bin:/usr/sbin:/sbin");
        let nvm_bin = PathBuf::from("/home/u/.nvm/versions/node/v25.2.1/bin");
        let volta = PathBuf::from("/home/u/.volta/bin");

        let path = with_dirs(
            launchd,
            vec![PathBuf::from("/bin"), nvm_bin.clone(), nvm_bin, volta],
        );

        assert_eq!(
            path,
            "/usr/bin:/bin:/usr/sbin:/sbin:/home/u/.nvm/versions/node/v25.2.1/bin:/home/u/.volta/bin"
        );
    }

    /// An npm codex is a script whose interpreter sits beside it, and the probe
    /// runs before any cache could put that dir on `PATH`. A fake interpreter
    /// stands in for `node`; the probe passes only if the candidate's own dir
    /// was handed to it.
    #[cfg(unix)]
    #[tokio::test]
    async fn the_app_server_probe_finds_the_interpreter_beside_the_candidate() {
        use std::os::unix::fs::PermissionsExt;

        let dir = std::env::temp_dir().join("carbon-binpath-probe-test");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let script = |name: &str, body: &str| {
            let path = dir.join(name);
            std::fs::write(&path, body).unwrap();
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
            path
        };
        script("carbon-fake-node", "#!/bin/sh\necho 'codex app-server'\n");
        let codex = script("codex", "#!/usr/bin/env carbon-fake-node\n");

        assert!(speaks_app_server(&codex).await);

        std::fs::remove_dir_all(&dir).unwrap();
    }
}
