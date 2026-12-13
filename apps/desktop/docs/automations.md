# Automations

Scheduled and Board-triggered prompts, each run a fresh session in the project checkout ([automations.rs](../src-tauri/src/automations.rs), [AutomationsPage](../src/components/automations/AutomationsPage.tsx)). Board triggers live in [board.md](board.md); the CLI and its permission ceiling in [orchestration.md](orchestration.md).

**Effort is optional and read leniently** (`effort_or_none`). `automations.json` is one parse, so a level only a newer build can spell drops to the agent default rather than failing the file and reading as no automations. The CLI takes no `--effort`: an edit through it that changes agent or model clears a saved effort, since a level belongs to the model it was picked for.

## Automate this session

The sidebar row's right-click menu opens Automations with the editor filled in from the session (#11). `automationFromSession` ([automateSession.ts](../src/lib/automateSession.ts), tested) maps the session: title, project, agent, model, and effort only when a model is named. Asking becomes Auto, as does any mode the editor has no row for, since a manual run stops at its first card with nobody there. An agent with no Auto keeps asking, and the editor says what that means. The schedule is the editor's own default.

**The prompt is drafted on the server** (`draft_automation`, [draft.rs](../src-tauri/src/automations/draft.rs)). It reads the main thread's prompts and replies off the log (`orchestration::conversation`), cuts each, and keeps the first prompt plus the newest turns within 12,000 characters. A chat that writes `</conversation` has it broken, so it cannot close the fence. The ask goes through `title::ask_cheap`, the child a title runs in: cheap model, scratch directory, the chat fenced as data. **Only Claude Code and Codex draft**, the session's own first: Claude's child runs with `--tools ""` (a deny list was measured leaving 22 tools, `NotebookEdit` and `Workflow` among them) and Codex's in a read-only sandbox. fx keeps its tools under `--system`, and a chat quoting web pages or issues is not text to hand an agent that can act. One 90s deadline covers the whole chain, since the editor waits on it.

A failed draft is an answer, not an error: the command returns the first prompt beside the reason, so the editor never waits on a second call. A reader who typed while it ran keeps their text, and the draft is offered beside the note instead. A server older than this answers `unknown command`, which leaves the field empty with the reason; it also drops a saved effort without a word.

The prefill lives in `App` until the editor closes, and leaving the page drops it, or the next visit would reopen the editor.
