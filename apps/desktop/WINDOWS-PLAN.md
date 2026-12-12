# Carbon for Windows

Target Windows 11 x64 as a standard user with WSL disabled. Local projects,
agents and terminals run natively. Local fx is the agreed exception. Remote
servers can still offer fx. Qualify ARM64 and older versions separately.

## Building the test installer

The [Windows workflow](../../.github/workflows/windows.yml) builds an unsigned
per-user NSIS installer on Windows Server 2022. It never publishes a release.
The installer job uploads its test artifact only after the installed app passes
[the smoke test](scripts/windows-smoke.ps1). Check the separate compiler and
CLI test job on the same commit before trusting the artifact.

To reproduce the build on a Windows x64 development machine, use MSVC with
the Windows SDK, CMake, Rust stable, Node 22 and the workspace version of pnpm.
Run the commands below from the repository root in a Developer PowerShell.
Stop at the first failure.

```powershell
pnpm install --frozen-lockfile --filter carbon
Set-Location apps/cli
cargo build --locked --release --target-dir ../target/cli
Set-Location ../desktop/src-tauri
cargo build --locked --release --no-default-features --features serve --bin carbon-serve
Set-Location ..
pnpm tauri build --features cef --no-bundle --ci
Set-Location src-tauri
cargo build --locked --release --features cef --bin carbon-helper
Set-Location ..
pnpm tauri bundle --features cef --bundles nsis --config src-tauri/windows/bundle.json --ci
```

Find the installer under `apps/desktop/src-tauri/target/release/bundle/nsis`.
Run the smoke script only on a disposable account. It installs and uninstalls
Carbon, edits that user's PATH and login entry, and opens a desktop window.
The browser downloads a versioned, hash-checked runtime on first launch.
Install FFmpeg for recordings with `carbon setup --tools ffmpeg`.

## Standalone CLI and server

The [Windows CLI workflow](../../.github/workflows/windows-cli.yml) packages
`carbon.exe` and `carbon-serve.exe` together. Extract the artifact and then
the inner ZIP into one directory. From that directory, run `.\carbon.exe setup`
to start a standalone server. Use `.\carbon.exe server stop` to stop it
and remove its login entry. The desktop app manages its own bundled CLI.

The PowerShell [installer](../web/public/install.ps1) is staged for
`/install.ps1`. Its release feed requires a matching `cli-v*` release with
`carbon-x86_64-pc-windows-msvc.zip` and its `.sha256` file. The Windows
workflow only uploads test artifacts. It does not publish these assets or
deploy the website. Test the public download separately before announcing it.

The installer reads `CARBON_INSTALL_DIR` (default `~\.local\bin`),
`CARBON_CHANNEL` (`stable` or `beta`), and `CARBON_CURRENT_VERSION` to avoid
downgrades. An explicit `CARBON_VERSION` tag allows a reinstall or downgrade.
`CARBON_UPDATING=1` skips first-time setup. The previous server keeps its
running sessions until it restarts.

## Connecting to a Windows PC over SSH

Use the destination account's OpenSSH login. If Carbon is missing, choose
the trusted `Carbon_<version>_x64-setup.exe` from the extracted build artifact.
Carbon sends it over SSH, compares the SHA-256 digest and runs per-user setup.
The digest checks transfer integrity. It cannot verify the publisher of an
unsigned installer. The app forwards the loopback port reported by the running
server. No public installer URL is required.

The Windows smoke test runs the receiving script and verifies the returned
port and token. Test the SSH transport between two machines before release,
including reconnects and interactive agent sign-in.

## Release checks

The original assessment used Carbon 0.33.5 at `4e2f4f0e`. Treat the checks
below as release criteria. An implementation or a successful build alone
does not establish parity.

## What to prove first

Run these checks before committing to a release date. Keep the results internal
until the full checklist passes.

1. **Agent support.** Test each supported agent's protocol, login, shell
   tools, file edits, approvals, stop, resume and upgrades. Check that the
   local picker omits fx while a connected Mac can still offer it.
2. **One local session.** On a clean Windows machine, launch a Windows build
   from Start, open a Git worktree, run Codex, answer an approval, close the
   app mid-turn and reconnect. Run the Carbon CLI from that agent. Verify a
   complete quit stops its children and leaves an unrelated terminal running.
3. **One embedded browser.** Host Chromium in a Tauri window. Use two sessions
   with different cookies. Verify focus, resizing, popups, a download, Inspect,
   an annotated Ask, a screenshot and a recording. Exercise the same session
   through `carbon browser` with the app open and again after quitting.

A successful
prototype establishes a path to the port. It cannot establish release readiness.

## Agent checks

Carbon launches installed CLIs. Each vendor's installation instructions below
establish platform availability only. Exercise the [actual adapters](src-tauri/src/harness/)
and use the [Mac behavior matrix](../docs/content/using-carbon/agents.mdx) for
the features each agent supports.

| Agent | Native Windows evidence | What Carbon must prove |
| --- | --- | --- |
| [Claude Code](https://code.claude.com/docs/en/setup) | Native install. Git for Windows provides Bash. Anthropic lists its own sandbox as unsupported on native Windows. | Exercise streaming, permissions, worktrees, skills and resume. Check sandbox-dependent workflows separately. Carbon approval cards cannot substitute for OS isolation. |
| [Codex](https://developers.openai.com/codex/windows/) | Windows CLI and native sandbox documented. | Check app-server, sandbox policies, paths, approvals, uploads and forks. |
| [pi](https://docs.pi.dev/latest/windows) | Native process. Git Bash is the default shell for Bash tools. | Check RPC, extensions, tool commands and provider login. |
| [Grok Build](https://docs.grok.com/build/overview) | PowerShell installation documented. | Check `grok agent --no-leader stdio`, trust, authentication and tool prompts. |
| [fx](https://fx.sh/setup.sh) | The installer accepts Linux and Darwin only. | Out of scope locally. Verify that remote fx sessions still work. |
| Other ACP agents | [Catalog platform selection](src-tauri/src/harness/agents/catalog.rs) covers macOS and Linux. | Resolve Windows distributions and test local binaries, package launchers and custom agents. Inventory missing vendor builds against the Mac catalog. |

## Implementation order

Keep the React interface, Rust session engine, event log and server protocol
shared. Keep operating-system differences behind small interfaces. Port both
the desktop app and the CLI. Keep the existing Mac and Linux checks running.

### 1. Get native build feedback

The MSVC workflow checks the CLI, background server, desktop, browser and
helper. [Cargo.toml](src-tauri/Cargo.toml) enables CEF on Windows, shares
PNG support and scopes Unix and Mac dependencies to their targets.
[Windows configuration](src-tauri/tauri.windows.conf.json) uses native
window controls. [Hide to tray](src-tauri/src/windows_window.rs) keeps
Island open. Quit exits the UI and leaves the server running.

### 2. Run the server, CLI and local tools

| Area | Work | Pass condition |
| --- | --- | --- |
| Background server | Replace [launchd](src-tauri/src/launchd.rs) and [Unix signals and locks](src-tauri/src/serve.rs) with per-user startup, supervision, single-instance locking and controlled shutdown. Keep the authenticated local WebSocket. | Login, crash recovery, sleep and repeated starts leave one server per home. Quit keeps turns running. Quit completely stops them. Restart for update waits for idle. |
| CLI and caller identity | Port [both](../cli/src/main.rs) [ends](src-tauri/src/orchestration.rs) of the Unix socket. Evaluate [user-restricted named pipes](https://learn.microsoft.com/en-us/windows/win32/ipc/named-pipe-security-and-access-rights) and [client process identity](https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-getnamedpipeclientprocessid) against [peer verification](src-tauri/src/peer.rs). Install the CLI and skill. Keep the CLI and GUI executables in distinct locations. | A real child reaches its own session. An unrelated process cannot claim that session. Another user cannot access the pipe, tokens, private files or one-use secrets. |
| Processes and terminals | Replace [Unix discovery and cleanup](src-tauri/src/local_servers.rs). Evaluate [Windows Job Objects](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects). Exercise the [existing PTY](src-tauri/src/terminal.rs), PowerShell, Git Bash, MCP, server discovery and port sharing. | Interactive login, input, resize, reconnect and cancellation work. Stop cleans up only the intended process tree. A manually started dev server appears in its checkout. |
| Agent setup | Port [executable discovery](src-tauri/src/binpath.rs), install instructions, PATH, argument quoting, login and update commands. Cover native executables and npm launchers. | The same agent works from Start and a shell, including paths with spaces and non-ASCII names. |

### 3. Preserve files, projects and remote work

- Fix [worktree recognition](src-tauri/src/store.rs) and [remote path routing](src/lib/transport.ts).
  The former splits on `/.claude/worktrees/`. The latter qualifies only paths
  starting with `/`. Test drive letters, UNC paths, mixed separators, case,
  long paths and junctions. Open, rename, recover and remove worktrees without
  touching the parent project or a different checkout.
- Preserve atomic writes, private permissions and link protections across
  [shared Atom files](src-tauri/src/atoms/shared.rs), Canvas media, Board,
  credentials, MCP and [secret handoffs](src-tauri/src/secrets.rs). Test
  concurrent writers, interrupted saves and denied access outside the project.
- Test file watching, search, diff, Git, GitHub, issue links, Pages, slides,
  fonts, Canvas export, Board PDF previews, video editing and rendering.
  Include CLI-driven edits and reopen saved work on the other platform.
- Replace hard-coded [SSH tool paths](src-tauri/src/ssh.rs) and [wake commands](src-tauri/src/wake.rs).
  Test Windows as client and host, including Mac/Linux peers, phone pairing,
  tunnels, file transfer and reconnect during an approval. Check iOS decoding
  if path encoding or any wire field changes. Verify automations, Atoms, Board
  and queued sessions with the desktop closed.

### 4. Deliver the browser and desktop integrations

- The [CEF bindings](https://github.com/tauri-apps/cef-rs) support Windows.
  Carbon's [host](src-tauri/src/cef/cef.rs) uses AppKit and its
  [fallback](src-tauri/src/lib.rs) reports the browser unavailable.
  Share tab state, history, automation and annotation logic. Port the child
  window, event loop, input, rendering, helpers and runtime delivery. Extend
  the [headless download table](src-tauri/src/headless/download.rs) and
  [recording encoder](src-tauri/src/recording.rs). Test DevTools, keyboard
  navigation, downloads, browser isolation and recovery from a failed download.
- Build a Windows equivalent of the [Swift Island](../island/Island/).
  Test the global shortcut over another app, edge placement, task switching,
  transcript, permission cards, dictation, capture, annotation and sending
  while the main window is closed. Cover multiple displays and mixed scaling.
- Replace silent fallbacks for [file and image paste](src-tauri/src/attachments.rs),
  [notification clicks](src-tauri/src/notifications.rs), [fonts](src-tauri/src/fonts.rs),
  [opening editors](src-tauri/src/apps.rs) and [mute restoration](src-tauri/src/transcription/audio.rs).
  Test microphone denial, device changes, offline transcription, drag and drop,
  window controls, touchpad navigation, Ctrl shortcuts, remapping and tooltips.

### 5. Qualify the download

Build a signed per-user [NSIS setup executable](https://v2.tauri.app/distribute/windows-installer/)
on Windows. Include the CLI and helpers. Test WebView2 provisioning, Chromium
setup and retry on a machine without developer tools. Check
[Windows signing](https://v2.tauri.app/distribute/sign/windows/) and
[Tauri updater signatures](https://v2.tauri.app/plugin/updater/) separately.

Extend the [app release](../../.github/workflows/release.yml),
[CLI release](../../.github/workflows/release-cli.yml),
[update feeds](../../.github/workflows/publish-updates.yml) and
[download resolver](../web/src/lib/download.ts). Preserve Mac downloads and
both stable and beta channels. Test clean install, upgrade during a live turn,
failed update, recovery, uninstall and reinstall with existing user data.

## Release decision

Run the same checklist on the release Mac build and the installed Windows
candidate. Record OS, architecture, build, agent versions and evidence for each
row. Require an actual Windows run for every promised behavior. For in-scope features, a disabled
control, a silent fallback or a skipped check leaves that
row open. Recheck vendor availability before each release decision.

Record the tested commit and the Windows CI run with each manual test.
A hosted runner cannot verify physical microphones, trackpad gestures,
mixed-DPI screens, third-party account logins or the signed upgrade path.
