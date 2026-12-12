# Spaces videos

A video saved from chat becomes a standalone project on the Carbon server that holds it. The gallery and tab use the pair of server ID and video ID. Opening the card loads OpenMotion Studio directly.

## What can be saved

**Any MP4 on the server, through two commands** (CBN-344). `save_recording_video` takes a session's own `carbon browser record` file and nothing else. `save_space_video` takes any path whose canonical target is an `.mp4` file: a render an agent made, a file the reader picked. Both end in the same `save_file`. The recording command stays because a server from before CBN-344 knows it alone, so recordings keep saving on an older remote.

Four places call the second one:

- **Chat.** An `.mp4` path in an assistant message that is no recording draws `AgentVideo` in [Markdown.tsx](../src/components/chat/Markdown.tsx). It asks `read_file` first, which is what allows that one file to be streamed, the way opening it in the Files view does. A path holding no video draws nothing. Successes are cached by path so a message re-rendered while streaming keeps its player; failures are not, so a path named before its file existed is asked for again. A cached video that fails to load is forgotten and asked for once more, since a server's grant lives in its memory and a restart drops it, and a render named mid-write fails on its half. Save is offered only where the real file ends in `.mp4`. A player that cannot decode the file leaves Save to Spaces standing.
- **Files view.** The video viewer puts Save to Spaces above an MP4, and keeps it where the file reads but will not play.
- **Spaces → Videos.** Import videos opens the app's file picker and saves to This Mac, whose server reads the same disk. Hidden in a plain browser, which has no picker that names a path.
- **`carbon video save <path>`** (protocol v33). The CLI resolves the path, since the server has its own working directory, and sends `CARBON_SESSION_ID` as the source. No `--machine`: the file is on the caller's machine.

Collapsed work and the More tab's media grid still list recordings alone.

## Storage

The server hashes the file, stages a copy and manifest, checks the copy, then renames the staging directory into place. Identical bytes produce the same project ID on that server. Deleting the source session leaves the project intact.

Each project lives in `CARBON_HOME/videos/<id>/`. The directory holds `video.json`, the read-only `original.mp4`, the editable `studio/` workspace and `exports/<job-id>/`. The authenticated file route serves the original and finished exports. It excludes the editor workspace and daemon token.

## OpenMotion Studio

Carbon installs [OpenMotion 0.2.1 at its pinned revision](https://github.com/nexu-io/openmotion/tree/34df9b1aeae201c127ce2f7a1db3f42deed486aa) after the user chooses **Set up**. Setup needs Node.js 22.18 or later, installs the locked npm dependencies, builds Studio and fetches OpenMotion's checksum-verified render binaries. The installation lives under Carbon's configuration directory. Each video has its own loopback editor daemon and workspace. On first open Carbon seeds that workspace with one clip, a copy of the recording at its original dimensions and duration.

The desktop opens a sandboxed iframe on `carbonstudio://<server>--<video>/`. Its custom protocol sends authenticated requests to the owning server. The server forwards only the project, asset, history and timeline operations the embedded editor needs. The server token stays outside the frame. Studio and composition documents receive a same-origin content security policy. The frame has no Tauri capability. Cloud generators, account setup and filesystem import have no proxy route.

**Main track magnet starts on.** OpenMotion leaves it off, and with it off, trimming the start of a clip keeps the clip where it was, so the export opens on black. With it on, both a trim and Split then Delete move the clip to 0 and shorten the composition, measured in WebKit. `embed.html` writes `rippleEditEnabled: true` to the Studio's `hf-studio-ui-preferences` only where nothing is saved, so a reader who turns it off keeps it off; each video is its own origin, so each starts on once.

## Agent edits and exports

**Copy MCP config** supplies a stdio configuration for an agent on the owning server. The adapter exposes OpenMotion's project read, edit, list versions and restore version tools, scoped to this video. The agent reads the current revision, version and composition before editing. The open Studio checks the version file and delivers changes through its own conflict-aware file-change handler. **Version history** can restore the previous edit.

**Exports → Export MP4** renders the saved revision through OpenMotion. Carbon tracks the job ID and keeps the finished file under the project's exports directory. The job continues when the panel closes. On reopening, Carbon checks any outstanding jobs with the owning server. The original and the editable workspace remain available separately.

The storage and integration code lives in [videos](../src-tauri/src/videos/). The gallery and editor tab live in [Spaces](../src/components/spaces/).
