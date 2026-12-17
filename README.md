# Carbon

Carbon is a macOS workspace for Claude Code, Codex, Grok Build, pi, and fx.
Run coding agents side by side in a native chat UI, give sessions separate Git
worktrees, and review files, diffs, pull requests, issues, and browser previews
without leaving the app.

[Download for macOS][download] · [Website][website] · [Docs][docs] · [Changelog][changelog] · [Releases][releases]

## See Carbon in action

Select a preview to open the full film.

<table>
<tr>
<td rowspan="2" width="41%" valign="top">
<a href="https://carbonhq.sh/presentation/campaign/satellite.mp4"><strong>Film ↗</strong></a> · 1:04<br />
<a href="https://carbonhq.sh/presentation/campaign/satellite.mp4"><img src="docs/readme/films/satellite.gif" alt="A satellite view of Earth zooms in on Europe." width="100%" /></a>
<sub>All made from Carbon</sub>
</td>
<td width="59%" valign="top">
<a href="https://carbonhq.sh/presentation/campaign/product-film.mp4"><strong>Product film ↗</strong></a> · 1:00<br />
<a href="https://carbonhq.sh/presentation/campaign/product-film.mp4"><img src="docs/readme/films/product-film.gif" alt="A tour of the Carbon Board and Atoms." width="100%" /></a>
<sub>Build what’s next</sub>
</td>
</tr>
<tr>
<td width="59%" valign="top">
<a href="https://carbonhq.sh/presentation/campaign/atoms-launch.mp4"><strong>Atoms film ↗</strong></a> · 0:31<br />
<a href="https://carbonhq.sh/presentation/campaign/atoms-launch.mp4"><img src="docs/readme/films/atoms-launch.gif" alt="Spheres form a colourful Carbon Atom." width="100%" /></a>
<sub>Carbon Atoms</sub>
</td>
</tr>
</table>

## Try Carbon

1. [Download Carbon for macOS][download].
2. Install and sign in to at least one [supported agent CLI][agents]. Carbon uses
   the agent already installed on your machine.
3. Open a project in Carbon and start a session.

See the [installation guide][install] for setup, the [server guide][server] for
remote and headless use, and the [canvas guide][design] for Carbon’s canvas.
Report bugs or request features in [GitHub Issues][issues].

Carbon is licensed under the [Apache License 2.0](LICENSE).

## Atoms

Give an [Atom][atoms] a recurring job, like preparing release notes. It keeps
its own chat, memory and routines, so it can remember your preferred format
and delegate work to project sessions. Open **Activity** to review its tasks.

## Canvas

Open **Design → New canvas** to [design alongside an agent][design]. Draw a
frame, add text and shapes, then use **Ask** to pin feedback to a layer or
area. Carbon saves the editable design in your project’s `canvases/` folder.

## Spaces

Keep [Pages, slide decks and videos][spaces] together. Link one project brief
to several projects and choose **Use in task** to share a specific revision
with an agent. The conversation keeps that revision even as the brief changes.

## Issues

[Connect GitHub or Linear][trackers] to browse issues and save filtered views.
Type `#` in a prompt to pick an issue. The linked issue stays in the session’s
right panel while you work. You can also draft a new issue with an agent and
review it before publishing.

## Automations

[Schedule a prompt][automations] to run in a fresh session in your project’s
checkout. For example, run a link check every morning and review the results
from **Automations**. You can pause the schedule or run it on demand.

```bash
carbon automation new "Run the link checker and list broken links" --schedule "daily 09:00"
```

Carbon runs without a Carbon account. Connect agents with your own subscriptions or API keys, attach local projects, or add a server you manage in Settings → Servers. The public workspace contains the desktop, website and docs apps; it does not require a hosted account service.

## Layout

| Path                | What                                                   |
| ------------------- | ------------------------------------------------------ |
| `apps/desktop`      | The Tauri app. React 19 + Vite frontend, Rust backend. |
| `apps/web`          | Marketing site. Next.js, deployed to Vercel.           |
| `apps/docs`         | Docs at carbonhq.sh/docs. Blume, deployed to Vercel.    |
| `apps/cli`          | The `carbon` CLI agents use to fan work out.             |
| `crates/carbon-proto` | Wire types shared by the CLI and the app.              |
| `apps/ios`          | SwiftUI client for Carbon servers. XcodeGen project.    |

## Getting started

For desktop development on macOS, install Xcode Command Line Tools, a Rust
toolchain and cmake. Use the pnpm version in `package.json`; the docs app needs
Node 22.19 or newer. Install and sign in to the agent CLIs you want to run.

```bash
pnpm install --frozen-lockfile
pnpm app    # desktop app
pnpm web    # marketing site on :3000
pnpm docs   # docs site on :4321/docs
pnpm test   # frontend tests
```

Everything else runs from the package's own directory:

```bash
cd apps/desktop && pnpm tauri build
cd apps/desktop/src-tauri && cargo test
```

Run each line from the repository root. The desktop dev shim chooses a free
port and a separate data home for each worktree. `pnpm dev` inside
`apps/desktop` starts only Vite; it does not start the native app or server.
The embedded CEF browser needs the extra setup in
[browser.md](apps/desktop/docs/browser.md).

`cargo test` regenerates `apps/desktop/src/types/events.ts`. Always follow a
filtered run with a bare `cargo test`.

The [engineering docs](apps/desktop/docs/README.md) map subsystems and checks.
See the [docs app guide](apps/docs/README.md) for its build and rewrite setup,
and the [iOS guide](apps/ios/README.md) for native build and test commands.

To check the standalone runtime, build `carbon-serve` from `apps/desktop/src-tauri` with `cargo build --no-default-features --features serve --bin carbon-serve`. Then run `node scripts/verify-standalone.mjs` from `apps/desktop`. The check uses two temporary data directories and loopback servers to verify local projects, agent account discovery, and a user-managed remote connection.

## The `carbon` CLI

A standalone binary. It talks to Carbon's background server over a Unix
socket, normally `~/.carbon/carbon.sock`, so an agent in one session can
create, list and message others. The server keeps sessions running when the
Mac app closes. A release app installs the bundled CLI in `~/.local/bin`;
headless machines use the installer:

```bash
curl -fsSL https://carbonhq.sh/install.sh | sh
```

On Linux the same line makes the machine a Carbon server: [carbonhq.sh/docs/server](https://carbonhq.sh/docs/server).

Dev builds and explicit `CARBON_HOME` overrides use their own sockets.
Agents receive `CARBON_ENDPOINT` for their owning server. See
[server and transport](apps/desktop/docs/server-and-transport.md) before
starting another server on this machine.

## Releasing

**App:** tag `vX.Y.Z` (stable) or `vX.Y.Z-beta.N` (beta). The tag must match
`apps/desktop/src-tauri/tauri.conf.json`, and a stable release needs a
matching section in `apps/desktop/CHANGELOG.md`.

**CLI:** tag `cli-vX.Y.Z` (stable) or `cli-vX.Y.Z-beta.N` (beta), matching the
version in `apps/cli/Cargo.toml` exactly. Cut one beside every app release, beta
included, so a server can run the core that release expects.

## Sponsors

Carbon is free and open source. [Sponsor Carbon][sponsor] to keep it that way.
Monthly sponsors at $250 or more get their logo and name here.

<!-- sponsors: add each $250+ monthly sponsor's logo and name below -->

[Become the first sponsor][sponsor]

## Credits

Full licence texts are in [THIRD-PARTY-LICENSES.md](THIRD-PARTY-LICENSES.md).

**Themes.** Four palettes are MIT ports, colours theirs and token names ours:
[Catppuccin](https://github.com/catppuccin/catppuccin),
[Cobalt2](https://github.com/wesbos/cobalt2-vscode) (Wes Bos, Roberto Achar),
[One Dark Pro](https://github.com/Binaryify/OneDark-Pro) (Binaryify) and
[gruvbox](https://github.com/morhetz/gruvbox) (Pavel Pertsev).

**Marks.** The [pi](https://pi.dev) mark is MIT, © Earendil Inc. &
Contributors. Claude's and OpenAI's are their owners' trademarks and only name
the agent a session runs on.

**Transcription.** Dictation runs locally on
[transcribe.cpp](https://github.com/handy-computer/transcribe.cpp) (MIT).
Models are `handy-computer`'s GGUF conversions from Hugging Face, CC-BY-4.0
with their base models' terms. The dictation sounds are
[Handy](https://github.com/cjpais/Handy)'s marimba pair, by CJ Pais, MIT.
Handy's name and brand assets are not used here.

[download]: https://carbonhq.sh/download
[website]: https://carbonhq.sh/
[docs]: https://carbonhq.sh/docs
[changelog]: https://carbonhq.sh/changelog
[releases]: https://github.com/carbonhq-labs/ade/releases
[agents]: https://carbonhq.sh/docs/using-carbon/agents
[install]: https://carbonhq.sh/docs/get-started/install
[server]: https://carbonhq.sh/docs/server
[atoms]: https://carbonhq.sh/docs/using-carbon/atoms
[design]: https://carbonhq.sh/docs/using-carbon/canvases
[spaces]: https://carbonhq.sh/docs/using-carbon/spaces
[trackers]: https://carbonhq.sh/docs/settings/issues
[automations]: https://carbonhq.sh/docs/cli/automations
[issues]: https://github.com/carbonhq-labs/ade/issues
[sponsor]: https://github.com/sponsors/carbonhq-labs
