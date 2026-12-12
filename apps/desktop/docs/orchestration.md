# Orchestration

**One agent can fan work out into several sessions**, each with its own worktree and sidebar row. Three commands: create, list, send.

**This is the first inbound channel into the app.** Every other command travels frontend → Rust; this one travels agent → Rust → frontend, so the frontend learns about a session from an *event* rather than a return value. That inversion is the whole of what [orchestration.rs](../src-tauri/src/orchestration.rs) adds. The work goes through `SessionManager::send_msg`, the same function the composer reaches, so a session created this way is not a second kind of session.

**Three shipped pieces, one line of glue.** The app serves a unix socket (on a Mac, its background server does — see _The Mac's background server_); `carbon` is a standalone CLI in its own crate; a skill documents it; one line in [system_prompt.md](../src-tauri/src/harness/claude_code/system_prompt.md) names the capability plus install command. **On a Mac the app ships the CLI**, inside the bundle; see below.

**Commands are `noun verb` — `session`, `server` (this machine), `machine` (the machines it reaches), `draft`, `automation`, `issue`, `share`, `video` — and every spelling that shipped before stays a hidden alias** (`new`, `ls`, `send`, `setup`, `serve`, `service`, `tunnel`, `share <port>`, `--from`, `--install`). Not courtesy: the app's SSH connect runs `carbon service start` and `carbon setup --install` on remote boxes, and a tunnel's systemd unit runs `carbon tunnel`, against whatever CLI that box has — so the app keeps calling the old names, which every CLI answers. A bare group prints its help rather than acting (clig.dev).

**The CLI is deliberately its own program** — it has to run on Linux, where no Carbon app exists. Own crate, own `cli-v*` tag, `curl -fsSL https://carbonhq.sh/install.sh | sh`. The Mac app carries a copy of the same crate rather than answering CLI verbs from its own binary, which links Tauri, CEF and whisper: every `carbon session ls` would pay that load. It links neither the app nor tokio: one connect, one write, one read, exit. **Wire types live in a third crate**, `crates/carbon-proto`, compiled into both sides so request shapes cannot drift — a drifted shape fails with no error and the command simply stops working. No root Cargo workspace, and this adds none: `src-tauri` has its own `.cargo/config.toml` carrying the ts-rs export path, and a workspace moves the target dir out from under it.

## Install and versioning

**On a Mac the app ships the CLI** (#771). `release.yml` builds `apps/cli` for both arches and `lipo`s them ([cli-sidecar.sh](../scripts/cli-sidecar.sh)); the `tauri.cli.conf.json` overlay hands it to the bundler as `externalBin`, which signs it with the app and puts it at `Contents/MacOS/carbon-cli` — not `carbon`, the app's own executable's name there. Three files, since tauri-build copies the per-arch sidecar while compiling each arch and the bundler takes the `-universal-apple-darwin` one; so the overlay lives in the release alone, and `tauri dev`, `cargo check` and a local `tauri build` never ask for it, the last shipping no CLI. **Every launch of a release build copies it to `~/.local/bin/carbon` where the bytes differ**, then runs `carbon skill install` — every launch, so a failed skill write is retried ([cli.rs](../src-tauri/src/cli.rs)). The `carbon` the reader's login shell resolves gets the same copy where it is somewhere else and a regular file answering `carbon …`, since one installed with `CARBON_INSTALL_DIR` ahead of `~/.local/bin` would keep answering stale; a symlink there is someone's own build and is left alone. Bytes, not `--version`, because the CLI's version moves only with a `cli-v*` tag and two app releases can carry different CLIs under one number. **A copy, never a symlink**: App Translocation runs a first launch from a path gone when the app quits, and a moved or deleted app breaks a link too, where the CLI must work with the app closed. Written out rather than `fs::copy`, which carries the quarantine xattr, and renamed into place, since the kernel kills a signed binary rewritten under its cached signature. So the CLI always matches the app's `PROTOCOL_VERSION`, with no network, and **`carbon update` on a Mac with the app does nothing and says so** — copy-on-launch and update would otherwise fight. Same rule as `may_serve` (`setup::app_runs_this_home`): a server on a `CARBON_HOME` of its own still updates, since its `carbon-serve` rides `cli-v*` and nothing else moves it. There the installer is handed `carbon-serve --version` rather than the CLI's own, since the app rewrites `carbon` and not the `carbon-serve` beside it: the CLI's version would stop at "already current" with the server behind, and dropping the version altogether would let leaving beta downgrade. A `carbon-serve` too old to answer is reinstalled. Mac and Linux CLIs can diverge, which `PROTOCOL_VERSION`/`OLDEST_SPOKEN` already cover.

**Everywhere else `install.sh` resolves the newest `cli-v*` tag itself, and `carbon update` re-runs it.** That is Linux, where `carbon-serve` rides the same release, and a Mac with no app. `/releases/latest/download/` is unusable because app and CLI publish into the same repo, so that URL belongs to whichever released last. Instead ask the releases API (`?per_page=100`) and take the first `tag_name` starting `cli-v`; the API answers newest-first, and `sort -V` is not portable. `CARBON_VERSION` is a literal-tag override. **Failed resolution refuses, never falls back** — a rate-limited API quietly installing something ancient is the exact failure being removed. **The channel is the tag's shape, never GitHub's `prerelease` flag**: a `-` after the version (`cli-v0.12.0-beta.1`) is a beta, stable (`CARBON_CHANNEL` unset) skips those, and beta takes the newer of the newest of each — a beta sorting below its own release, so a stable hotfix cut after a newer beta never moves a beta install back. `carbon update` reads its channel off its own version, so a beta binary stays on beta and no setting can drift from it; `--channel` moves it. **Leaving beta downgrades nothing**: `install.sh` stops unless the resolved tag is *newer* than `CARBON_CURRENT_VERSION`, so a beta CLI on the stable channel stays until a stable release passes it, the app's own updater's rule. That check lives in the installer alone. The flag on the release is a label for people and nothing reads it.

**The protocol version is checked before the request is even looked at**, and the refusal **names which half is behind** — `envelope.v < OLDEST_SPOKEN` means the CLI is behind, say `carbon update`; `>` means the app is behind, say update the app. Naming the wrong half is worse than naming neither, since only one cure is runnable from an agent. **The envelope must still parse at a version the app no longer speaks** — the check is a layer *above* parse, or a v1 line answers "could not parse the request" where it should answer "run `carbon update`". Both pinned by test.

**Bump rule: bump when the default the old side falls back to is undetectable.** An old app ignoring `model` runs on its own default, which the caller can see and judge; an old app ignoring `from` starts the worktree at `origin/<default>` and answers *identically to success*, so a session spawned to review unpushed work reviews none of it and reports everything fine. Wrong work that looks like right work is what earns a bump. Currently **v43**: v2 = `from`, v3 = `issues` and `LinkIssues`, v4 = `LinkIssues.identifiers` → `issues` (renamed, not extended, so two shapes cannot be confused), v5 = `Browser`, v6 = `fast` — an old app ignores it and runs at ordinary speed, which answers identically to success since nothing in the transcript says which tier served the turn, v7 = the `carbon draft` requests, which an older app reads as a broken CLI rather than as an app to update, v8 = `carbon share`, for the same reason, v9 = the server list (now `carbon machine`), v10 = the session verbs, `share ls` across sessions, and `from` renamed `base` — a create or draft naming a base goes out as v10 and nothing else does, since an older app ignores `base` and starts at `origin/<default>`, v11 = `set_remote_access`, v12 = `on_machine`, since an app that ignored the machine would run the request on the Mac, v13 = `write_issue` — `carbon issue comment` and `carbon issue status`, which an older app cannot parse, so the refusal names the app rather than saying the request could not be parsed, v14 = the `carbon pages` requests, for the same reason; v15 = one-use secret requests; v16 = keyed session create/send, since ignoring the key would repeat work silently; v17 was used for managed preview commands; v18 = durable agent messages and delivery status/cancellation; v19 = opt-in delegated tasks and immutable results; v20 = capability discovery and JSON creation receipts; v21 = explicit work recovery and deduplicated continuation; v22–v29 = Spaces decks and the Canvas verbs, listed beside `PROTOCOL_VERSION`; v30 = `carbon automation`, whose schedule crosses as the text typed so the server keeps the one parser. v31 = Canvas code round trips: `layer html --replace` and JSX, since an older server ignores `replace` and appends a copy, which answers like success. v32 = `canvas rename`, which an older app cannot parse. v33 = `carbon video save`, for the same reason. v34 = `carbon board`: posts, replies, reads and tasks on the server's Carbon Board, which an older app cannot parse. v35 = files on `carbon board` posts, since an older server would post the words alone and answer success; a post with no file still goes out as v34. v36 = `carbon board channels`, `archive`, `restore` and `delete`, which an older app cannot parse. v37 = a machine's wake command, `set_server_wake` and `wake` on `add_server`: a v36 app saves the machine without it and answers success, so only an add carrying one needs v37. v38 = `carbon task adopt`, which an older app cannot parse. v39 = `carbon session setup`, a worktree setup's state, wait and rerun. v40 = `carbon pr watch`, `unwatch` and `ls`, which an older app cannot parse. v41 = `carbon session read` and `carbon session wait`, for the same reason. v42 = `carbon session questions` and `carbon session answer`, for the same reason. v43 = `--permission-mode` on `session new`, and a ceiling carried with a forwarded create, draft start or automation (`PERMISSION_CEILING`): an older app ignores both and runs the child at the inherited mode, which answers like success. See [secrets.md](secrets.md) for the value-submission boundary. `OnMachine` stamps v12, or the inner request's version when that is newer, so a write sent with `--machine` is refused the same way. **The app answers every version from `OLDEST_SPOKEN` up to its own, and the CLI stamps each request with the oldest version that carries it whole** (`Request::version`), so a bump breaks only the requests that need it — a v7 CLI runs everything but `carbon draft` against a v6 app, and that one is refused naming the app. `OLDEST_SPOKEN` moves only for a rename, never for an addition.


## The socket

**Unix socket, not an HTTP port.** The release server listens at `~/.carbon/carbon.sock`. `store::home_override()` moves the socket to `<home>/carbon.sock`, including the default dev homes: `~/.carbon-dev` for the main checkout and `~/.carbon-worktrees/<name>` for a worktree build. The older `carbon-dev.sock` fallback applies only when no home override exists. The child receives `CARBON_ENDPOINT` for its owning server; an ordinary shell CLI otherwise defaults to the release socket. Use that injected endpoint or an explicit scratch-home socket when testing. See [server and transport](server-and-transport.md) for home ownership and the Mac background process.

**The boundary is the directory's `0700`, not the socket's `0600`.** `bind` applies the process umask, so a socket lands world-writable under a permissive one and stays that way until a chmod runs a moment later — a window another local account can connect through and reach session creation unauthenticated. A directory cannot have that window, since connecting needs search permission on every dir in the path. `~/.carbon` was `0755`, which also made every transcript readable by any local account. **Narrowing is best-effort, so `serve` checks rather than assumes**: a dir still group- or world-reachable → refuse to bind, naming `chmod 700`. Cost a feature, never the app — as does any `serve` error, logged and dropped in `setup()`.

**Connect fails three ways, and only one of them is about the app being up.** `NotFound` and `ConnectionRefused` are the two shapes a closed app leaves and are named outright rather than used as a fallback — a full listen backlog, an interrupted call and a timeout are all this connect failing with the app very much alive. `PermissionDenied` is its own answer and deliberately **not** stated flatly as a sandbox: the kind covers `EACCES` as well as `EPERM`, and `connect(2)` returns it for search permission on a path component too, neither of which escalation fixes. That hedge is pinned by test, and the cure is named in three places — the error, [SKILL.md](../../cli/skill/SKILL.md) and [developer_instructions.md](../src-tauri/src/harness/codex/developer_instructions.md) — reword them together, since rewording the error alone leaves both docs answering a sentence nothing emits. (A Codex-side unix-socket allowlist was looked for and is not reachable: the only config surface is a `[permissions.<name>]` profile, and any custom profile aborts with SIGABRT on `codex-cli 0.151.0-alpha.7.1`.)

## Sharing `~/.carbon` between builds

**An older build doesn't merely lose a write, it downgrades the schema.** The index is rewritten whole, so a build reading it round-trips every entry through *its own* struct and silently drops every field it cannot represent — a released build beside a dev one erased `thread_id` from every Codex session, and resume then answered "this session has no Codex thread" for work still perfectly alive. A file lock fixes none of this. `SessionIndexItem.unknown` (`#[serde(flatten)]`) is what fixes it, and it protects only versions carrying it, so it goes in **before** the field it saves, never after.

**An unknown *variant* is a different failure, and flatten covers none of it.** A value serde cannot spell fails the line, and the index parses as one `Vec`, so a failed line is the whole file — a dev build writing `"harness":"pi"` made a released app read 256 real sessions as none. **`Harness` is fixed by carrying the spelling**: `Harness::Other(&'static str)` holds the name verbatim and `wire_name` writes it back unchanged. A placeholder would be **worse than a crash** — it parses fine, then silently rewrites the harness of every session it doesn't recognise. `Harness::ALL` excludes it and `names_a_cli()` answers false. **`ApprovalPolicy` and `SessionStatus` stay unfixed, deliberately**: neither can carry a string, since both must resolve to something real to spawn with, and `ApprovalPolicy` falling back to `Auto` makes a session **freer than the reader asked**. Per-entry tolerance is no good either, since "fail its own entry" can only mean *drop* it, and a dropped entry is a **deleted** one on the next whole-file write.

## Creating sessions

**Spawned sessions always take a worktree, and no flag turns it off** — three issues in one checkout overwrite each other. `--no-worktree` and `--worktree-name` both existed and were removed; the agent has no basis for picking a name and a supplied one is one more thing that collides.

**`--base` moves where the tree starts, not who owns it.** `-w` forks from `origin/<default>` whatever is checked out, so a spawned session could not see the work of the session that spawned it — which put the obvious use, *a second model reviewing what the first just did*, out of reach. `--base <session-id | branch | ref>` still makes a new worktree, based at that point. Sharing a live checkout stays out of scope.

- **Mechanism: Carbon makes the tree itself.** [create_worktree](../src-tauri/src/git.rs) runs `git worktree add --no-track -B worktree-<name> <path> <base>` and the child spawns **into** that directory with no `-w` at all. So the tree exists before the child does — a real `snapshot_tree` baseline rather than `base_ref_tree`'s approximation — and carries no lock.
- **Session ids resolve through [`session_branch`](../src-tauri/src/store.rs), the same reading `sessionBranch` in [pr.ts](../src/lib/pr.ts) takes.** Two readers, neither can call the other, so the rule is stated and tested twice; what it must not become is two *different* rules. Id is tried before ref, since a v7 uuid is no branch name anybody types.

**Model, effort, harness and permission mode inherit from the parent**, each overridable by flag. No parent means Rust's own default, since the composer's remembered pick lives in frontend localStorage; `ModelId::default()` cannot serve, being `Unknown`.

- **Model and effort both stop at the harness boundary.** The model half is obvious; the effort half is not — the two ladders share every name (`low`…`max`) and Codex accepts whatever is passed, so a Claude parent's `high` lands silently on a Codex child whose own default is `medium`.
- **Whether to inherit at all is the agent's question and lives in [SKILL.md](../../cli/skill/SKILL.md) alone.** A parent on Fable, or above its harness's own default effort, wants the user's answer before fanning out. Restating it in `system_prompt.md` would be a second copy on the app's release train.

**A session never sets work running freer than itself** (#472). `ApprovalPolicy::rank` orders the modes by what an agent may do with nobody there to approve it — `plan`, `manual`, `dontAsk`, `auto`, `bypassPermissions` — since a spawned or messaged session is exactly that. `dontAsk` sits above `manual` because Codex runs sandboxed commands under it that `manual` asks about, and below `auto`, which also approves by classifier or sandbox and can still ask to go further. The calling session's mode is the **ceiling**:

- `session new --permission-mode` broader than the ceiling is refused, and so is a named mode the harness would run as another (`effective`). An inherited mode the harness lacks **steps down** (`HarnessControls::step_down`) to the broadest it offers below it, since the harness fallbacks in `harnessControls.json` widen: grok runs `dontAsk` as yolo, pi everything but `plan` as no gate. Where nothing sits that low, `manual`, which asks before every action and is the floor the plan fallbacks already chose.
- `session send` to a target broader than the ceiling is refused, **except the caller's own parent chain** (`is_ancestor`): the parent chose the narrower child and asked for its report, which is how a `plan` reviewer hands back findings. The target is judged by the mode it **runs** (`effective`), not the one it records: a pi session recorded `auto` runs ungated.
- `draft start` on a draft running broader than the ceiling is refused, not narrowed, since the draft's mode is somebody's pick. `draft new` stores the inherited mode narrowed to the ceiling.
- `automation new`, `edit`, `run` and `resume` refuse a stance broader than the ceiling; an edit to a freer automation's prompt is a prompt that runs freer, and a run or resume starts a freer session. The default stance is `manual` narrowed to the ceiling, refused by name where the agent has no such stance. Pause and remove start nothing.
- A named mode on an ACP agent is refused: it runs its own agent mode and reads none of these. **An inherited one is not enforced there**, which is the ceiling's one open edge.

**The caller is who the kernel says as well as who it claims.** `CARBON_SESSION_ID` is the agent's to clear or rewrite, and a ceiling keyed on it alone lifts the moment it is dropped, since no claim reads as a terminal. So `ceiling_for` takes the narrowest of two sessions: the one `peer::calling_session` finds the socket caller running under (the claim when `verified_session` confirms it, else a scan of every live agent pid), and the one claimed. Either can only narrow, and **a claim the kernel contradicts is refused**: the claim is also the child's recorded parent, and a parent is the one session a narrower one may always message, so a faked claim would otherwise buy that exception. A caller under no agent and claiming none is a terminal and holds no ceiling, as before; so is a process cut loose from its agent's tree (backgrounded in a subshell that exits, then reparented to launchd), which the kernel cannot place. The ceiling binds what an agent runs under `Bash(carbon:*)` with no card, not one laundering its identity past a card the reader approved. The scan never waits on a slot: a busy one, mid-send or mid-spawn, answers the pid `Session::init` last recorded for it (`AGENT_PIDS`), since skipping it let a caller under that session read as a terminal.

**Read at the socket and nowhere deeper** (`route`). The server's own relays — a task result going home, a pull — carry no ceiling, or a narrowed child's result could not reach its broader parent. A forward carries `Forward.ceiling`, and the carried caller's mode is clamped to it, so a far side from before this inherits the narrower mode. Create, draft start and automation create, edit, run and resume forwards from a capped caller stamp v43 so an older far side refuses rather than running free; a send is judged on the sending side against the far side's `session_index_item` row, so it works against any server.

**Depth cap 2, walked not stored.** A spawned session may spawn; its children may not. Walk `parent_session_id` up the index at create time with a cycle guard, rather than storing a `depth` free to disagree with the chain it describes.

**The CLI resolves the project as the main worktree, and `--show-toplevel` cannot do it** — the caller is almost always an agent standing *inside* a linked worktree, where that command answers the tree, not the repo, and the app rightly takes the caller's value over its own guess. The result was sessions whose Changes, commits and PR all read a directory that doesn't exist. The first record of `git worktree list --porcelain` is the main worktree wherever you run it; a bare repo answers `None`. Not `-z`, which wants git 2.36. **Projects are deliberately not attached**, since `add_project` bumps `last_selected` and would let an agent's call quietly change the project the app reopens. **Project order is the reader's**, set by dragging in Settings and kept on the device (`ade.projectOrder`, `orderProjects` in [space.ts](../src/lib/space.ts)) — each server's `projects.json` holds only its own share and the merge puts local first, so a remote project dragged among local ones snapped back to the end. The owning server still takes the move within its share. `last_selected` answers only which project launch reopens.

**`carbon` raises no consent card, and that is one flag**: `--allowedTools "Bash(carbon:*)"`, additive, with everything else still routed through `can_use_tool`. Verified against v2.1.241, not assumed — a pattern that fails to match fails *silently*, as an unexpected card. **Test with a command that mutates**: a read-only one like `echo` is auto-allowed whatever the rule says, so it reports success for a pattern matching nothing.

**The child gets `PATH` put back.** A bundled `.app` inherits launchd's `PATH`, so `carbon` installed to `~/.local/bin` is not there for the agent — the same trap [binpath.rs](../src-tauri/src/binpath.rs) solves for `claude`. Appended, not prepended.

## Durable agent inbox

The CLI's `session send` uses protocol v18 and always asks for durable acceptance.
It generates a request key when none is given. Legacy v6/v16 wire callers keep
their original send behavior; a receiver older than v18 refuses the new request.

[`inbox.rs`](../src-tauri/src/orchestration/inbox.rs) stores the attributed payload,
sender snapshot and delivery state under `<home>/agent-inbox/`. The retry receipt's
operation ID is the message ID. A repeated request or forwarded receipt resolves
to that same record, including when a crash lost the receipt's final reply.
Private atomic writes sync the file and its directory before acceptance is returned.

One worker per recipient dispatches accepted messages in acceptance order when its
turn is idle. Different recipients run independently. The session lock spans reading
the recipient's recorded settings and sending, so a relay cannot overwrite a newer
model, effort or permission pick. Settled recipients wait until unarchived. Stop
retains pending mail; the cancelable composer queue stays memory-only and unchanged.

`carbon session delivery <session-id> <message-id>` reads current state as JSON.
`cancel-delivery` cancels accepted mail, and target deletion fences both dispatch
and new acceptance. Submission cannot be recalled. `submitting` is synced before
publishing the prepared prompt, and `submitted` after the transport returns success; this records
submission, never completion or a result observed by a parent.
The outcome write follows the session's turn bookkeeping: saving a large payload
must not delay opening the turn until after a fast harness result has closed it.

Startup reconciles interrupted submissions against native Claude Code and Codex
user-message records containing the delivery's unique transport marker. Recovery
rediscovers native files by the recorded harness/session identity, including logs
created after submission starts or Codex rollouts moved into the archive. Carbon's
pre-send log is never proof. Missing or unfamiliar evidence leaves `uncertain`,
with no automatic resend. Other harnesses have no native recovery reader yet and
remain uncertain across this gap. The CLI protocol changes no app/serve command
arguments, normalized events, or iOS wire types.

To exercise real process crashes with an isolated home and a fake harness, build
`carbon-serve` with `cargo build --no-default-features --features serve --bin carbon-serve`
from `apps/desktop/src-tauri`, then run `python3 scripts/test-agent-inbox.py` from
`apps/desktop`. This also checks forwarding, FIFO, Stop retention, deletion,
native evidence, receipt recovery, dead children, composer cancellation, a
notification turn opening during preparation and immediate replies while large
delivery records are saved. It needs Python 3, Node with WebSocket support and `cc`.

## Retry receipt storage

**`session new` and `session send` accept an optional `--request-id`.** Legacy unkeyed wire requests retain their old shape and version. Retry-key support requires v16; the current CLI also requires the v18 durable inbox for sends. Both requirements propagate through `OnMachine`, so an older receiver refuses before ignoring them.

[`receipts.rs`](../src-tauri/src/orchestration/receipts.rs) stores one private record per request under `<home>/orchestration-requests/<scope>/`, plus a lock file. Scope combines the caller session (or terminal) with the original forwarding server's durable UUID. A create reserves its session ID and worktree name before any side effect. The payload hash uses sorted keys, omits null optionals and excludes the retry key. New defaulted request fields must omit their defaults on serialization to keep existing fingerprints stable.

**One file lock spans reservation, execution and reply persistence.** Receipt writes sync the file, rename it, then sync the directory before execution. Blocking writes retain the lock even if their awaiting task is canceled. A concurrent retry waits and then replays the saved reply. Reusing a key with a different payload fails. Records have no expiry: removing one would let a late retry execute again.

**A missing outcome is uncertain, never an instruction to resend.** The receipt retains operation/session IDs and the planned worktree name. An existing index row cannot prove submission: the row is written before spawn, and a worktree can exist before the row. Failures known to precede submission are saved as definite errors; the CLI tells the caller to fix the cause and use a new key. Failures once `SessionManager::send_msg` begins are conservatively uncertain. A transport failure without a receipt tells the caller to retry the same ID, not allocate another.

Forwarding carries the original fingerprint and source UUID before paths or base refs change. A keyed forward first sends a typed `LookupReceipt` query, before reading the source parent or resolving its base. Only an explicit missing receipt permits preparation; saved outcomes replay even after the source parent is deleted. The separate command fails closed on older receivers rather than risking an ignored flag that executes a create. Receipt replay happens before remote localization, and remote machine decoration descends through the recorded reply. The serve-only `orchestrate` arguments gained two optional fields; iOS does not call this agent orchestration command. No normalized event or composer command shape changed.

A legacy `Sent { queued: true }` means accepted into the current memory-only queue. Current CLI sends receive `Delivery` through the durable inbox instead.

## Delegated tasks

Protocol v19 adds `task` options to create/send and the `Task` request group.
Defaulted options are omitted, preserving old receipt fingerprints and legacy
reporting behavior. `--task` returns a separate task UUID; `--await` links it to
the caller's unfinished task. A new task may reuse a child only after its previous
result is published. Worktrees, session ancestry and Crew remain unchanged.

[`tasks.rs`](../src-tauri/src/orchestration/tasks.rs) stores a private, versioned
registry under `<home>/delegated-tasks/`. Atomic writes sync both file and directory
under a retained flock. An operation's reservation precedes child submission;
receipt replay recovers the task even if the original reply was lost. A task is
not the session's unread status or the harness's checklist.

The worker tails normalized JSONL from durable byte cursors, skips subagent
frames and freezes the closing result. Inbox prompt event IDs are recorded before
append under the task lock, so replay binds the exact opening prompt and each
completion wake. Awaited results must be terminal and their wake prompts must
have reached the parent before its next completed turn can publish a result.
Background-task counts do not enter that rule.
Registration cursors end at a complete newline even if a log append is in
progress. Each task also records pre-existing inbox identities, so historical
uncertainty cannot hold later work open. A malformed transcript interrupts that
task; it cannot stop unrelated replay or delivery. Final responses retain every
committed text block in the latest assistant message. Known interrupted terminal
reasons publish an interrupted task outcome even when the session UI represents
the stopped turn as completed.

Finalization takes the child's session slot before the task lock, reads pending
inbox work and respects the composer queue. Acceptance retains the cancellation
fence through its inbox write. Submission retains it through durable submission
intent and prompt append. No task lock waits for a session slot or harness RPC.
Cancellation and completion effects have independent workers, so a slow parent
or child does not stop replay for another task.

Completion uses one reserved inbox identity per task, independent of wake waves.
The task result is immutable; delivery and acknowledgment are separate mutable
metadata. `completionAcknowledged` means the local parent's log contains the
wake followed by a main-thread completion, not proof the model understood it.
Remote completion travels in either direction (#418). Where the child's server
reaches the parent's, it pushes: a keyed relay of one `SendMessage` with
`requestId` `task-result-<task id>`. Where it cannot, which is a sandbox behind a
tunnel, the parent's server pulls ([`collect.rs`](../src-tauri/src/orchestration/collect.rs)).
A machine pulled from holds no token for the parent's server, so a pull may
never deliver more than a push would need one for. **Every task delegation to
another machine is bound before it is sent**: `on_machine` writes the machine,
the parent session and the request id to `<home>/delegated-tasks/remote.json`,
and refuses to send one it could not record. The machine's answer fills in the
task id; a reply lost on the way back leaves the request id, which the child's
record also keeps and hands back beside each completion. A pulled completion is
taken only where a binding names that machine, that parent session, and either
that task id or, while no task id is known, that request id, which then claims
it so no second task can. Anything else is refused and logged, never delivered
and never acknowledged. Only machines holding a binding are asked, every 10s; a
binding goes once its task is settled, when its machine leaves the list, or
after a week with no task id. **A delegation an older build sent has no binding, and
`carbon task adopt` is its way in.** Nothing on the parent records one: a
version 1 watch keyed a task to a machine with no parent session, and wrote an
entry for any task reply, `task status` reads included; the parent's task
registry holds only tasks it runs. So such a watch is dropped unread, and the
session that delegated runs `carbon --machine <name> task adopt <task-id>
[--request-id <id>]`. The parent's server asks that machine for the task
(`TaskRequest::Adopt`, v38, answered on this machine alone and refused when
forwarded). The caller must be verified as the session it names
(`peer::verified_session`: the kernel shows it running under that session's
agent), so a `CARBON_SESSION_ID` set by hand or claimed from inside another
session is refused. It binds only where the machine's record names the calling
session as the parent and, where it keeps one, the same request id
(`TaskSummary.requestId`, kept since this change; the CLI printed it as
`Request <id>: …` at delegation). One session can therefore never adopt another
one's task. A task already delivered is answered and not bound. The pull still
needs the child to answer `task_completions`, so a child from before this change
has to be updated first. The serve command `task_completions` answers with the exact
forward the push would send, and the parent answers it through
`answer_forward`, so push and pull meet on one receipt and one inbox message. Only a task's own completion shape is taken:
durable, untracked, keyed on that task. The push needs no binding: a machine
that can push holds a token for the parent's full `orchestrate`, which already
lets it message any session there. `task_completion_delivered` then marks
it delivered on the child's server, only after the parent's inbox accepted it;
a lost reply means one more pull, which replays the receipt. Only the parent's
own deletion record (`inbox::delete_target`, written before the index row goes)
makes a result undeliverable: it is sent back as `deliveryError` and marks the
record `delivery_refused`, which neither push nor pull offers again, while the
result stays readable in `task status`. Anything short of that leaves it
pending: an unreachable machine, a failed lookup, a session missing with no
deletion record, an unbound completion, and a refusal the parent's receipt
recorded, since that records transient failures too. Any other `deliveryError` is an older build's word for an
unreachable parent: it is still offered, and the next failed push turns it back
into `completionPending`. Each machine's pull runs on its own, and a machine
still answering the last round is skipped, so a silent one never holds back
the rest.
While the parent has not collected it, `task status` shows `completionPending`,
not `deliveryError`. **The push applies the same rule as the pull**
(`Pushed` in `tasks.rs`). A parent this server itself deleted is answered by its
own deletion record first, with nothing pushed or asked. Otherwise the push
finds the server holding the parent session and
sorts that server's answer: delivered; a refusal it recorded, which replays to
every retry, so the push stops (`push_refused`) and the result waits for a pull,
pending with that refusal named rather than "cannot reach"; or the deletion
refusal (`inbox::RECIPIENT_DELETED`, which only a deletion record produces, and
which `send_message` now gives for a deleted session whose index row is gone).
A deleted session no longer has a holder for `locate` to find, so the push then
asks every machine it reaches `session_deleted`, and one that says so makes the
result undeliverable as the pull would. Anything short of a reached server's
answer, an unrecorded or uncertain one included, is "cannot reach", retried
every 30s. Remote parent consumption
is not mirrored back, and cross-server awaited edges are refused rather than
silently ignored. Task reads use their owning server, with `--machine` when
needed. `CARBON_TASK_PULL_MS` shortens the pull interval, for tests.

Task cancellation durably fences the selected task and awaited descendants,
clears their pending mail and composer follow-ups, and kills their active child
processes. It suppresses descendant wakes still awaiting submission and emits
one root cancellation result after subtree cleanup. Submitted work is not
recalled, and published results are never replaced. Ordinary Stop is unchanged.
Question snapshots are descriptive; existing live cards own their callbacks.
Projection does not wait for the session slot: tracked creates announce their
indexed row before handshake, so a startup question remains visible while
creation or preflight holds that slot.
Wait returns on a blocking card or timeout without canceling. Startup replays
complete boundaries before marking unfinished active work interrupted; accepted
queued tasks survive. It never guesses that an interrupted task succeeded.

Build the serve binary, then run `python3 scripts/test-delegated-tasks.py` from
`apps/desktop`. The scratch-home replay goes through production parsing, mapping,
logging, task persistence and inbox delivery. It checks multiple waves, busy/idle
parents, explicit awaiting, questions, cancellation, follow-ups, worktrees and
process crashes. Run `scripts/test-agent-inbox.py` as the existing delivery
regression as well.

## Watching a pull request

**An agent watches its own PR with `carbon pr watch` and is woken through its inbox** ([pr_watch.rs](../src-tauri/src/pr_watch.rs), #471). A failed check, the required checks passing (every check where none is required), a review or comment from anyone but the account `gh` runs as, a conflict, or no checks 15 minutes after a push each go into one wake listing what changed. The watch stays on across wakes and ends on merge (silent), close (one last wake), settle or deletion, `carbon pr unwatch`, reads failing for over an hour (one last wake), or five comment-only wakes in a row — the loop guard for two bots answering each other, reset by any check, conflict or push news.

- **One sweep per server every two minutes, never a poll per session.** A repo costs one marks read, and that read is `pr_marks` itself through `github::shared_marks`, cached by `owner/name` on the server: while the sidebar polls a repo (30s, focused window), a watch on it spawns nothing. A watched PR gets its own detail read (`QUERY_WATCH`, by number, measured at 1 point) only when its marks fingerprint moved (`headRefOid`, `updatedAt`, rollup, mergeability), while its checks run or mergeability is unknown, when the no-checks deadline is due, or every ten quiet minutes, since a check finishing need not move `updatedAt`. Missing from the open marks reads it too: closed, or past the hundredth.
- **`isRequired` needs the PR's number**, which is why the panel's branch-keyed query cannot answer for a watch.
- **What the agent has been told is the evaluator's whole state** (`Seen`), and `evaluate` is pure. A new watch seeds it from the PR as it stands, so failures and comments already there never wake; `watch` answers with them instead. Remarks are watermarked on GitHub's `publishedAt`, never `createdAt`, which on an inline comment is when its review was *drafted*: a review submitted after a later comment would sit behind the watermark and never wake. Ids within two minutes of the watermark are kept, since GitHub stamps to the second and its stamps disagree by one; the watermark never comes off this server's clock.
- **Failure counts time, not reads alone**: eight reads and an hour. A rate-limited hour or a laptop offline fails every watch at once, and waking every agent to poll `gh` itself would spend the same budget. A repo's marks are tried from each watch's checkout in turn, so one removed worktree cannot fail the rest.
- **A cancelled run beside another of the same name is ignored**: a concurrency group cancelling a duplicate is nothing the agent can fix.
- **Unwatch withdraws the wakes the inbox still holds** (`cancel_wakes`), and a wake accepted while its watch was being stopped is taken back the same way. One already submitted stays.
- **A wake is saved on the watch before the inbox is asked** (`PendingWake`, identity `pr-watch-<watch>-<n>`), and cleared after. The inbox refuses one identity with two prompts, so recomputing a wake after a crash would fail where resending the saved one replays.
- **Only the session's own agent may watch.** The caller must pass `peer::verified_session`; a hidden crew child and a settled session are refused. **A subagent is refused off the log, not the environment**: Claude Code hands a subagent's shell the main agent's environment byte for byte (v2.1.346), so the server reads the session log's tail for the open **shell** call running `carbon pr watch` and refuses one carrying `subagent`. Shell only: the main agent's own open Agent call can name the command in its prompt. No such call logged yet reads as the main agent's after a second's wait.
- **The viewer's own remarks never wake**, since the agent posts as that account. A reader commenting from the same account is not seen either.
- `CARBON_PR_WATCH_SWEEP_MS` shortens the sweep, for tests.

## Questions from a child

**A spawned session's question reaches its parent through the inbox** (#473,
[questions.rs](../src-tauri/src/orchestration/questions.rs)). Nobody may watch the
child, and `task wait` only sees a question while the parent is waiting. The
parent is the session that delegated the child's unfinished task, else the one
that created it. Questions only: a permission prompt stays with the user, and
the CLI refuses to answer one. **Nothing pi asks is routed**: pi has no
permission system, so its extensions gate actions through the same `confirm`
and `select` dialogs, and nothing on the wire tells consent from a question.

- **Fed from `Sink::emit`**, like `tasks::live_event` and `atoms::asks::observe`.
  `observe` keeps the open cards in memory synchronously, so `session questions`
  reads them at once, and hands opens and closes to one worker in event order.
  A question answered at once is therefore withdrawn after its notice is filed.
- **One inbox identity per question**: `child-question:<child>:<request>`. The
  inbox already dedupes on it, so a notice is never sent twice, restarts included.
- **A notice is withdrawn while it is only accepted**: on `permission_decided`,
  on a main-thread `turn_completed` (a blocking question holds its turn, so one
  open then died with it), on deleting the child (`questions::forget`, since a
  child dying after its index row went emits no closing turn), and at startup
  for every accepted one, since no child outlives its server. A Codex question
  that a message answers (`replyAsMessage`) outlives its turn and is withdrawn
  only by its decision. `tasks::live_event` drops it at the turn's end on
  purpose: it does not block, and held in task state an unanswered one would
  keep the task's result back for good.
- **Delivery is the inbox's**: it waits for the parent's turn to end. A parent
  blocked in `task wait` sees the question there, and answering it withdraws
  the queued notice.
- **Skipped**: a parent on another server, a settled parent, and an Atom, whose
  Board channel already shows the question to the user.
- **`session answer` takes answers by position** and keys them by each
  question's text, which is what the harness matches. A caller inside a session
  must be the session that created the child or delegated it a task, verified
  like `task adopt`. A caller naming no session is the user only when its
  process runs under no live agent (`peer::inside_a_session`), so `env -u
  CARBON_SESSION_ID` gets an agent nowhere. That check reads every slot with a
  2s bound, since a pi send holds its slot while blocked on a question, and a
  busy slot refuses rather than guessing. A closed list (`freeText: false`)
  refuses a label it does not hold.

Run `python3 scripts/test-child-questions.py` after building `carbon-serve` and
the CLI (`cargo build` in `apps/cli`).

## Skills

**The skill is embedded in the binary and written by `carbon skill install`** — downloading it separately is how a skill ends up describing a different version of the CLI than the one installed. Global at `~/.claude/skills/carbon/` **and** `~/.codex/skills/carbon/`, both written every install, since the CLI cannot know which agent the user runs.

**Freshness rides the CLI, never the app, and the chain closes on its own.** `include_str!` binds the skill to the binary at compile time; `install.sh` runs `carbon skill install`, and so does the Mac app after copying a new CLI out; `carbon update` re-runs `install.sh`. So every CLI update rewrites the skill, and on a Mac an app update moves it only because it moved the CLI. The skill and `PROTOCOL_VERSION` travel in the *same binary*, so a skill describing the wrong protocol is impossible without the CLI also being wrong. **The skill teaches how to cure a refusal, never which flag needs which version** — enumerating those ages badly and the agent cannot check versions anyway.

**Codex gets Carbon's rules as `developerInstructions`** on `thread/start` *and* `thread/resume` (a rollout carries none across). `baseInstructions` beside it is the wrong field — it *replaces* Codex's built-in prompt, tool docs included. Its own file ([developer_instructions.md](../src-tauri/src/harness/codex/developer_instructions.md)), since Claude's names `AskUserQuestion` and the Agent tool, neither of which exist on Codex. Both pinned by test.

## Other machines

**`--machine <name>` runs a request on another machine, and every Carbon server reaches the machines it holds a token for** (#740, #760) — Mac to VPS, VPS to VPS, VPS to Mac. Reach follows tokens, so it runs whichever ways the user added it: a VPS reaches a Mac only once given the Mac's Remote access address and token. A remote child reports to its parent with `carbon session send` where its machine reaches the parent's, and fails with "no session" where it does not.

- **The path is this server's own link** ([machines.rs](../src-tauri/src/machines.rs)), never the app's, so it works with the window closed and on a Linux box with no app. The agent's `carbon` wraps the request in `Request::OnMachine` (v12, or the inner request's version when that is newer); the server reads `servers.json` fresh, opens one socket, calls the far side's serve command `orchestrate`, and closes it. Nothing reconnects or pings. An SSH machine's login is kept while `ssh` lives, opened under a lock so two calls never replace each other's tunnel. A server from before #740 answers `unknown command`, which is reworded to "update it".
- **One list per home, one writer at a time.** `servers.json` is the Mac app's Settings → Servers list too. The app holds it in memory and rewrites it whole, so while the app is open the Mac's server sends `carbon machine` edits to it (`host_call`); with the window closed, or on a server with no app, the server edits the file itself under `SAVE`, and the app reads it fresh on its next launch. The app keeps its own live connections for its screens; reaching a remote's sessions through the Mac's server is #760's option B, not built.
- **What only the Mac's index knows travels whole** (`Forward`): the calling session's row and its depth (`Caller`), so the remote inherits model, effort, harness, stance and fast without looking up an id it has never seen, and checks the depth cap against the carried number; and the sender as a `MessageSender` with `machine` set to `carbon_proto::machine_name` (a Mac's `ComputerName`, else the host name). The remote takes both as given — it trusts its token holder already.
- **The project is matched on `origin`** (`git::origin`, host and path, lowercased, `.git` and scheme dropped), since the CLI fills `--project` with a Mac path. Failing that a path that exists there is taken as named; else the refusal lists that machine's projects.
- **A session id routes itself on a miss.** `route` looks locally first and only an id this index has never heard of is asked of every machine not turned off, at once and 5s each (`session_index_item`), so an ordinary call costs nothing. Only the socket's entry routes; a forwarded request is answered where it lands, so nothing bounces on.
- **`ls --machine all`** lists here and every machine not turned off, each remote row carrying `SessionSummary.machine`. A machine that fails to answer is skipped unsaid.
- **Machine and server verbs never cross** (`this_machine_only`), checked on both sides.

## Relaying messages

**`carbon session send` goes both ways, and that is one command not two.** A child reporting up and a parent handing a child context are the same operation. The message arrives as an ordinary prompt and *starts a turn*, so it wakes an idle agent; a target mid-turn queues it. Unrestricted to parent/child pairs on purpose — an id is an address. **Send passes the target's own recorded model/effort/permission back in**, which is what makes it inert: `send_msg` finds no change, so nothing respawns. A message must not reconfigure the session it arrives at.

**A relayed message names its sender twice, and neither copy does the other's job.** `user_message.from` = `MessageSender { session_id, title }`, set only by `send_message` and persisted so attribution survives replay; the prompt text carries `[message from the Carbon session "title" (id)]` as well. Both are built from one lookup in `attribute`, so the two cannot name different sessions.

**The transcript has no business parsing it back out.** Not for forgery — `from_session_id` comes from `CARBON_SESSION_ID` in the child env, so the **field is no more authentic than the prose**. Refused because a parse *fails silently*: a title holding a bracket, a reworded prefix or another harness's shape each break the regex and leave a relayed message drawn as the user's own. The bubble instead **rebuilds** the exact string `attribute` builds ([stripSenderPrefix](../src/lib/relay.ts)) and drops it only on `startsWith`, so drift fails by leaving the line **drawn**, never by eating the sentence after it. The log is untouched.

**A sender can outlive the session it names, so selection rolls back on an empty read.** Leaving a dead id selected looks harmless and isn't: `selectedSession` goes null while `selectedSessionId` still holds it, and `centered`/`isNewTask` both derive from that null — so the reader gets a *new task* composer while `handleSendMsg` still finds the id and resumes a session that is gone. `handleSelectSessionIndexItem` restores the previous pick and says "Session not found", which also covers a stale sidebar row.

**Two refs, answering different questions.** `selectedSessionIdRef` mirrors state, so it is a **render behind** and a read landing in that gap still sees itself as current. `selectionRequestRef` is written at *call* time and claimed at every site selection moves, and the rollback fires only where it still names this read. The rollback target likewise cannot be "whatever is selected", since selection is optimistic until its own read lands — hence `restorable` is the previous pick *only if loaded in `sessions`*, else `null`. Validity is judged **at rollback, not at capture, off `sessionsRef`**, since the closure's `sessions` is the render's copy and the rollback runs after an `await`. General rule: **state read across an await must come from a ref, not a closure.**

## Reading a session back

**`carbon session read` pages the session's own JSONL log, and `carbon session wait` watches what already records a turn** (#469, [transcript.rs](../src-tauri/src/orchestration/transcript.rs)). Neither asks the agent anything, so reading costs the target no turn.

- **The cursor is the line number, never `seq`.** Subagents restart `seq` and the log is append-only, so a 1-based line is the one position that never moves or repeats. A last line with no newline yet is half an append and is not counted, so a position never names half an event. `nextPosition` comes back on every page, the last included, so a caller holding it reads only what landed since.
- **Main thread only, and only what a reader would want.** Messages by default; `activity` adds tool calls, results, errors and turn ends. Subagent events are dropped, and unpersisted payloads never reach the log. A line this build cannot parse is skipped rather than failing the page. A turn edited and replayed shows both versions: the `turn_replayed` marker lands after the turn it retires, so a forward pager cannot hide it in time.
- **Caps live in `carbon-proto`** (20 items, 100 at most; 4000 characters, 50000 at most), clamped on the server too, since an older CLI's numbers cross the wire unchecked. A cut item keeps its head and says `truncated`.
- **Wait polls three places every 250ms**: the index's `in_progress`, which is exactly `turn_in_flight`; the inbox, since a message accepted and not yet handed over has no turn yet and a wait straight after `send` would otherwise answer before the work began; and the live card snapshot tasks already keep, so a question returns the wait early rather than holding it to its timeout. A background task can open a turn after the wait returns, which is the turn rule, not a gap in the wait.
- **The index says a turn ended before its log does.** `ingest` publishes `completed`, runs `follow_branch`'s git calls, then appends `turn_completed`, so a wait landing in between read the *previous* turn's outcome. A wait that finds a prompt logged after the newest turn end polls on for up to 2s (`SETTLE`) for the end to land. Bounded, because a restart resets a running status and logs no end at all. And the inbox is read before the status: the worker publishes `in_progress` before marking a delivery submitted, so that order cannot miss both. A settled recipient's mail is not counted, since it waits for an unsettle.
- **A wait stops when its caller hangs up.** An agent's shell tool can kill `carbon session wait` long before its timeout, so `handle_from` races the wait against a read on the socket. It works because no client half-closes after its request; one that did would lose every wait.
- **Lines are read as bytes.** An append cut inside a multibyte character is invalid UTF-8, and `read_line` would fail the whole page on it rather than leave the line for later.
- **A forwarded wait stops at 100s** (`FORWARDED_WAIT_SECS`), inside the 120s a machine call is given, so the caller reads `timedOut` instead of a dropped link. Both verbs route by session id like the other session verbs.

## Capability discovery

`carbon harness ls`, `carbon harness inspect <name>` and
`carbon model ls --harness <name>` use protocol v20 through `Discover`.
`orchestration/discovery.rs` reads the existing availability, model, mode and
option sources on the owning server. `--machine` uses ordinary forwarding.
Search and catalog-bound cursors cap model replies at 100 rows. ACP inspection
refers model choices to `model ls` and distinguishes unpublished options from
an empty published list; it never opens a session to probe.

`src/lib/harnessControls.json` supplies the composer and Rust discovery with the
same mode choices, fallback policies and live-control timing. The send gate also
reads that timing. Keep deferred fx controls distinct from in-place changes.

`session new --json` sets `CreateSession.configuration`, requiring v20 before
creation can run. The creation receipt reads configuration from the post-send
index snapshot; task creation returns it without a second registry write.
Retry replies preserve the saved receipt configuration, recovering it from the
acknowledged index only when the original reply was lost. Omitted on legacy
requests, this new flag does not change existing retry fingerprints. Ordinary
stdout stays the ID alone. No serve command or event schema changed, so the iOS
client's existing Codable payloads are unchanged.
## Interruption recovery

Startup records an interruption beside each affected session's browsing status.
Completed/unread sessions stay completed. A completed turn found in the transcript
repairs a stale running status instead of producing a false interruption.

The server reconciles inbox submissions, delegated tasks and reserved command
receipts before accepting clients or starting workers. An accepted message can
make its first delivery; an uncertain submission is never automatically repeated.
A task with accepted follow-ups or a recorded result awaiting dependencies keeps
that state. Dead-process questions and permissions expire; only a fresh harness
request can ask again.

Desktop, iPhone and the headless API read the same recovery report through
`list_work_recovery`. Resume sends a continuation immediately through the durable
inbox with a stable interruption ID. It asks the agent to verify existing effects
before continuing. A new prompt retires the recovery action after submission,
while the interruption reason remains stored. Retry is available only for a
delivery that failed before publication; task-owned opening messages require
inspection of the immutable task result.

`carbon recovery list [session-id]`, `carbon recovery resume <session-id> <id>`
and `carbon recovery retry <session-id> <message-id>` expose those same actions.
These commands require protocol v21 and support `--machine`. Reserved creates
whose outcome is unknown remain inspectable, including their reserved session,
worktree and request IDs. Retrying their original request still returns its
recorded outcome rather than creating a worker.

Run `python3 scripts/test-recovery.py` after building `carbon-serve`. It kills and
restarts the real server against a fixture harness, including concurrent Resume,
expired callbacks, queued task follow-ups, reservations and uncertain deliveries.

Recovery errors are isolated to the affected transcript, inbox record, receipt
or task registry. Unreadable task entries stay opaque and survive registry
writes; a malformed or unsupported registry stays untouched. Neither blocks
server startup. Every harness reader settles a dead child through the same
child-identity guard.

Recovery notices belong to an existing session, not a new task's composer.
Dismiss acknowledges an inspected outcome durably without changing its receipt,
delivery fence or task result. An acknowledged uncertain delivery can no longer
block an explicit continuation; its original message is never resubmitted.
`carbon recovery dismiss <session-id> <id>` uses the same acknowledgement.
