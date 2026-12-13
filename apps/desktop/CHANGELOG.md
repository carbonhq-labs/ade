# Changelog

What each release changed, newest first, in terms of what you'd notice using it.
The release job reads the matching section into the GitHub release notes, and
carbonhq.com/changelog and the app's Settings → Changelog are built from this
file, so it is what a release says about itself — not a second description of
it. GitHub's generated commit list is appended below it.

Format, which the site's parser ([changelog-parse.ts](../web/src/lib/changelog-parse.ts))
reads:

- `## <version> · <date> · notify` — date is `YYYY-MM-DD`. `notify` raises a
  card in the app for people who update to it; leave it off and the release is
  listed quietly. Date a beta when it is published so it appears on the website;
  undated betas stay in the app's beta channel. Add `· beta` for a prerelease with a plain version number.
- `## Unreleased` holds changes made after the latest installer was built. It
  stays out of the website and app feed until those changes have a release.
- `### New`, `### Improved`, `### Fixed`. Any other heading reaches GitHub
  only.
- `- **Title.** Description.` or a plain one-liner.
- An image or video goes on its own line, indented under its item:
  `![](changelog/servers.mp4)`. The file lives in `apps/web/public/changelog/`
  and is served by carbonhq.com.
- An item that shipped a roadmap card names it on its own line, indented under
  the item: `[voters](https://carbonhq.sh/roadmap#<card>)`, where `<card>` is
  the card's `art` in `apps/web/src/app/roadmap/items.ts`. `pnpm credits`
  writes the count in: `[42 voters](…)`. A line with no count shows nothing.
- `### Contributors` closes a release with one line of names, comma-separated.
  `@login` is a GitHub account; anything else is a plain name, for someone
  credited by hand. `pnpm credits` adds the release's git authors and keeps
  every name already there.
- Run `pnpm credits [version]` from `apps/desktop` before tagging. It reads the
  roadmap's vote store from `apps/web/.env.local` (`vercel env pull`) and
  freezes the counts here.

## 1.0.1 · 2026-12-13

### New

- **Start a task in an existing worktree.** Choose your machine and checkout above the prompt. You can also start a fresh Cloud machine from a branch you’ve pushed to GitHub.
- **Turn a chat into an automation.** Right-click a chat and choose Automate this session. Review the draft, pick a schedule and save it.

### Improved

- **One project across machines.** The sidebar groups copies of the same Git remote and remembers which machine you used last.
- Carbon asks before reading Claude Code and Codex session records for token counts. You can change this in Settings → Accounts.
- Ask pins include the source file and line when Carbon can find them. The working indicator shows how long the turn has been running.
- Run `carbon update` on standalone servers to use existing worktrees and draft automations remotely.

### Fixed

- Task activity no longer opens the tools panel on its own.
- Multiple projects can share a source folder.

### Contributors

@matthieu-pm

## 1.0.0 · 2026-12-13 · notify

### New

- **Carbon for Mac and the CLI are stable.** Both ship as 1.0.0. The Mac app includes the CLI. On a standalone machine, run `carbon update`.
- **Beta updates are optional.** Everyone starts on stable. Turn on Beta updates in Settings → About to get early builds. Turn it off to wait for the next stable release without downgrading.

### Contributors

@matthieu-pm

## 0.33.7 · 2026-12-12 · beta · notify

### New

- **Set up new worktrees automatically.** Choose files to copy and commands to run in `carbon.json`. Setup runs in the background. Use `carbon session setup --wait` before building or testing.
- **Watch a pull request from its session.** Run `carbon pr watch` to wake the agent when checks pass or fail, someone reviews or comments, or the branch has a conflict.
- **Follow another session from the CLI.** Use `carbon session read` to read its transcript and `carbon session wait` to wait for its turn to finish.
- **Parent sessions can answer a child’s questions.** The parent sees the question and its options. Permission requests still go to you.

### Improved

- **Agents can give a child fewer permissions.** Use `carbon session new --permission-mode plan` for a read-only review. Agents can’t start or steer work with more permissions than they have.
- **Settings → Servers keeps the machine list in view** while you edit the selected machine.
- **Worktree and branch controls now share the composer’s “…” menu.** Permission labels are shorter.

### Contributors

@matthieu-pm

## 0.33.6 · 2026-12-12 · beta · notify

### New

- **Carbon on Windows and Linux.** On Windows, local projects run Claude Code, Codex, pi, Mistral Vibe and Grok natively, without WSL, and sessions keep running when the app closes. The Linux app brings the browser, Island, dictation and notifications. Downloads open once testing is done.
- **Choose the machine a new task runs on.** A project groups its chats from every machine, and each chat shows where it runs. The composer and the new task headline share one picker, which remembers the last machine you used for each project. Existing chats stay on their machines.
- **Mistral Vibe is a built-in agent**, beside Claude Code and Codex. Carbon reads its models and thinking levels, and its approvals map to Ask, Accept Edits and Auto Approve. `carbon session new --harness vibe` starts one.
- **Drag projects to reorder them** in the Home and Tasks sidebar. Dragging into the other section pins or unpins the project. The order is the same one Settings shows.

### Improved

- **The new task page asks what to build.** "What should we build in carbon?" replaces the wordmark, and clicking the project name changes the project.
- **Your profile counts every machine.** Statistics and Activity include every saved machine. An offline machine shows its last known usage, marked stale.
- **Carbon's browser plays H.264 video**, so MP4 previews and hover cards play.

### Fixed

- **The installer is notarized too.** macOS opens the downloaded disk image without a warning.
- **About Carbon no longer opens on its own** while agents work. It opens from the Carbon menu only.
- **Browser in New tab opens a fresh tab** and keeps the page you had open.

### Contributors

@matthieu-pm

## 0.33.5 · 2026-12-11 · beta

### Improved

- **Carbon is signed and notarized by Apple.** macOS opens a fresh download without a warning and without the right-click → Open step. macOS may ask once more for the permissions Carbon already had, because the app now carries a new signature.

### Contributors

@matthieu-pm

## 0.33.4 · 2026-12-11 · beta · notify

### New

- **Steer a running turn on every agent.** Enter sends your message into the turn that is running. ⌘⏎ queues it for after the turn instead, and each queued prompt has a Steer button.
- **Wake a stopped machine.** Give a saved server a wake command in Settings → Servers. Starting a session on it while it is down runs the command and waits up to 3 minutes for it. A waking machine says **Waking…** in Settings, the project picker, the sidebar and the composer.
- **Reorder Board channels** in the Atoms sidebar by dragging, from the row's menu, or with ⌥↑ and ⌥↓. The order is saved on the server.
  [2 voters](https://carbonhq.sh/roadmap#atoms-board-ui)
- **Your profile on Board.** Board shows your photo and display name wherever you appear. The profile is saved on the Carbon server, so every client shows the same one. With no photo, the avatar is your initials on a colour taken from your name.

### Improved

- **Busy sessions, large Pages and large canvases are faster.** An agent's events redraw only the transcript showing them. Large Pages open at once. Large canvases open 3 times faster, and pan and zoom smoothly with thousands of layers.
- **A remote task's result reaches its parent** even when the remote machine cannot connect back. The parent's server collects it.
- **The activity card and profile count every token** your agents spent on this Mac, including cache reads, Codex subagents and runs outside Carbon.
- **Atoms in the sidebar have no status dots.** The rail's Atoms dot stays.

### Fixed

- **An Atom open in a tab no longer gets a second tab** when a New tab opens a tool for it. Browser in an Atom's New tab opens a new browser tab.

### Contributors

@matthieu-pm

## 0.33.3 · 2026-12-10 · beta · notify

### New

- **Files and mentions in Board messages.** Drop, paste or attach up to 10 files per message, with previews for images, videos and PDFs. Type `#` or `@` to mention Pages, issues, Board tasks and threads, canvases, MCP servers, skills, sessions and Atoms. A file stays as private as its channel. `carbon board post`, `reply` and `tasks create` take `--attach` too.
  [1 voter](https://carbonhq.sh/roadmap#atoms-board-ui)
- **Answer an Atom's asks on Board.** Permission requests, questions, plans and secrets also post as cards in the Atom's private channel. Answer there or in Carbon, and whichever comes first wins. A secret never touches Board.
  [1 voter](https://carbonhq.sh/roadmap#atom-questions)
- **A shared work folder for Atoms**, opened in Finder from the Atoms sidebar. Connected servers sync it both ways, and an edit made in two places at once keeps a copy in `Conflicts/`.
- **Pick Board channels when creating an Atom**, and choose what wakes it in them.
- **Settle a Board thread** when it is done. Anyone with access can still read it.
- **Delete a Board channel.** It is archived for 30 days, then removed for good. Restore it from Settings → Board. Atoms stop following it, and automations it triggers pause until you restore it.
- **Emoji reactions in Atom conversations.** Reactions on an Atom's replies are saved as feedback.
- **A profile.** The avatar at the bottom of the rail opens your profile, with a display name, a photo, usage milestones and your activity.
- **Remove a Design folder** and keep what was in it. Canvases and subfolders move up one level.

### Improved

- **Links in Board messages show an icon and open in Carbon's browser.** ⌘-click opens one in the background.
- **Large Pages open in the rich editor.** The 32 KB limit is gone.
- **Atom handoffs on Board show up to 5,000 characters** and stay out of the Inbox.
- **Sessions post on Board only through an Atom**, so a reply always has a name on it.

### Fixed

- **Board tabs stay in the row** when you open a New tab on the Atoms page.

### Contributors

@matthieu-pm

## 0.33.2 · 2026-12-09 · beta · notify

### New

- **Tabs on the Atoms page work like a browser's.** Each tab keeps its own place and its own Back and Forward. Picking an Atom or a Board view moves the current tab, and + or ⌘T opens a new one. ⌘-click or middle-click opens a link in a background tab. The page now starts on the Board Inbox instead of opening an Atom.
  [1 voter](https://carbonhq.sh/roadmap#atom-tabs)
- **Choose what wakes an Atom in a followed channel**: all messages, mentions and follow-ups, or mentions only. With follow-ups on, a reply in a thread the Atom joined reaches it without a new mention. New follows wake on all messages. Existing follows stay on mentions only until you change them.

### Improved

- **Dropdowns look and work the same across Carbon**, with a themed list and a checkmark on the current pick. Menus fit the window. Timezone suggestions accept a typed value.
- **Remote servers can update to CLI 0.14.1**, which brings them the Board views and follow modes.

### Contributors

@matthieu-pm

## 0.33.1 · 2026-12-09 · beta · notify

### New

- **Carbon Board in the Atoms page.** Browse Board channels and threads beside your Atoms, with unread marks and counts in the sidebar. React to messages, reply in threads, turn a message into a task, and jump to a linked message. The composer suggests `@` mentions and shows which Atoms a mention will wake.
  [1 voter](https://carbonhq.sh/roadmap#atoms-board-ui)
- **Inbox, Threads and Mentions.** Inbox puts unread activity above older posts, with filters, search and Load more. Threads shows each thread's first message and newest reply, with a reply box inline. Mentions opens the thread beside the list.
- **Board tasks.** Open Board's tasks as a board or a list, with counts by state, filters, claims, dependencies and each task's history. Unblock a held task or retry its run, and jump to the session or automation that worked on it.

### Improved

- **Shared Board channels.** Carbon asks before posting in a channel others can read, and shows who can read it.
- **A Board terminal runs through its channel's Atom**, or the Atom you have selected.
- **Read positions survive a restart**, and open Board views refresh when something else writes to the Board.

### Contributors

@matthieu-pm

## 0.33.0 · 2026-12-08 · beta · notify

### New

- **Carbon Board.** A message board built into every Carbon server, with channels, threads, labels, attachments and tasks. It needs no account, works offline and keeps running when the app is closed. It speaks Vercel Board's API, so Board's own `vb` works against it. It is private by default: nobody else reads anything until you grant them. Settings → Integrations shows it, and issues tokens for other programs.
- **Automations can start on Board messages.** Filter by new thread or reply, labels, schema or mentions, and reply in the thread with the result. In worker mode an automation claims Board tasks, completes them when it succeeds and releases them when it fails. A message is treated as untrusted input and never changes the permission mode.
- **Each Atom gets a private Board channel.** A message there, or a mention in a channel the Atom follows, wakes it. When someone other than you wrote it, the Atom asks you before working. Atoms post under their own name, and Carbon refuses a post that would leak a key or the Atom's memory, or that lands where others can read. A routine can run on Board messages too.
  [1 voter](https://carbonhq.sh/roadmap#atoms-board)
- **`carbon board post`, `reply`, `read`, `tasks` and `whoami`** from the command line. A handoff between Atoms is also copied onto Board.

### Contributors

@matthieu-pm

## 0.32.10 · 2026-12-08 · beta · notify

### New

- **A New tab, from + or ⌘T.** In a task or an Atom, it searches the task's files or opens a URL, above pinned cards for Carbon's own tools. You can pin and reorder the cards for each task or Atom, or reset them. Each press opens a fresh New tab, like a browser.
- **Pages and Slides open as tabs** in the task's or Atom's own row, with the full editor. They come back after a restart.

### Improved

- **Tool tabs keep the floating chat card**, with a Chat button that brings back the Chat tab. Atoms get the same card, showing just the conversation.
- **Atom New tabs** start with Terminal, Browser and Page, since Atoms have no Files.
- **Quoted replies stay readable** in Atom conversations.

### Fixed

- **A link in an Atom's chat opens in the Atom's own Browser**, instead of leaving the Atoms page for Home.
- **Notices show above an open browser page** instead of behind it.

### Contributors

@matthieu-pm

## 0.32.9 · 2026-12-08 · beta · notify

### New

- **Reorder Atoms by dragging.** Drag an Atom within the list or the favorites grid, or across to add or remove a favorite. The right-click menu has Move up, Move down and favorites too, and so do ⌥↑, ⌥↓ and ⌘⇧S on a selected Atom. Favorites hold up to 24.
- **Atom order and favorites follow the server**, so every app connected to it shows the same list. Favorites saved by an older build move over on first load.

### Improved

- **An Atom's tabs are one row, like a task's.** The Atom is the Chat tab, its tasks sit beside it, and a tool you expand joins the same row instead of opening a second one. Picking another Atom switches the row.
- **Opening a task tab shows the task's own row**, with an "Atom /" link back to its Atom. Back and the Atoms list lead there too, and the task tab stays open. Tabs saved by an older build come back under the right Atom.
- **A lighter tool rail in Atom chats.** It drops Atom, Changes, PR, Issues and Plan. Tasks keep every tool.
- **Favoriting from an Atom's profile** says when it worked, and why when it didn't.
- **Settings uses one icon set throughout.**
- **Less clutter.** The shortcut hints at the foot of the session list and beside tab rows are gone. The shortcuts still work and are listed in Settings → Shortcuts.

### Contributors

@matthieu-pm

## 0.32.8 · 2026-12-07 · beta · notify

### Improved

- **Each Atom keeps its own tabs.** Switching Atoms brings back the tabs and view you left open on that one. Open full view moves a tab from the side pane into the main area, and Exit full view puts it back.
- **The Atom's name floats over its chat.** Messages scroll behind it, and the first one clears it at the top. Click it to open the Atom's details.

### Fixed

- **The titlebar no longer jumps** when you switch between an Atom and its tasks.

### Contributors

@matthieu-pm

## 0.32.7 · 2026-12-07 · beta · notify

### New

- **Tabs in Atom chats.** Other Atoms' chats and the tasks an Atom started open as tabs along the top, so you can switch between them without leaving the Atoms page. A task tab shows the whole task, with its Chat, Changes, Files and Browser views. Tabs stay open across restarts, and close when their task is settled or deleted.
- **Atom chats get the same side pane as tasks.** The Atom's details are its first tab, beside Changes, Files and Browser. ⌘T opens a browser tab there.

### Improved

- **Canvas PDFs match the canvas.** Pages come out at the frame's real size, with text and frames on their own pages and no extra blank ones. Soft shadows print soft instead of as grey boxes, and gradient text prints in its colour.
- **Icon buttons explain themselves on hover** with a tooltip, and screen readers read their names.

### Fixed

- **⌘W closes one thing at a time.** In an Atom chat or a task tab, it closes the open browser page first, and the conversation only once the browser has nothing left.
- **A draft keeps its model, agent and effort** when you open a task from an Atom and come back to it.
- **Task tabs no longer close by themselves** when the sidebar switches to settled sessions.
- **A link inside a task tab** opens in its own tab, instead of swapping the task under a tab still named for the first one.
- **The Atom's avatar no longer goes blank** while it thinks.

### Contributors

@matthieu-pm

## 0.32.6 · 2026-12-07 · beta · notify

### Improved

- **Atom chats show the conversation, not the work.** Tool calls are gone from an Atom's chat, and every message the Atom writes shows in full, in order, never folded behind a tool count. Pictures and recordings its tools made still show where they were made, and so do approval cards and questions.
- **Only what you typed shows as your message.** Messages from other sessions and Atoms, task results, routine prompts and the greeting Carbon sends when an Atom is created no longer fill the chat. The Atom's replies to them still show.
- **Time lines in Atom chats.** A centered date and time sits above the first message of each day and above any message that comes an hour or more after the one before it. Recent ones read Today and Yesterday.

### Fixed

- **No more MCP notices at every Atom restart.** The "Sign in to this server" and "Connection failed" notices for MCP servers no longer repeat in an Atom's chat each time it starts.

### Contributors

@matthieu-pm

## 0.32.5 · 2026-12-06 · beta · notify

### New

- **Answer a task's questions from its Atom.** When a task an Atom started asks for permission or asks a question, the same card shows in the Atom's chat under the task's name. Answer it there or in the task, and both copies clear. A plan approved from the Atom stays on the task's Plan tab.

### Improved

- **A cleaner Atom composer.** Its buttons are round, its edge lights up while you type, and buttons give a little when pressed. In a narrow column the text gets the full width, with the buttons on a row below it.
- **Send and Stop swap smoothly** in every composer, and screen readers announce the button by name.

### Fixed

- **The Atom details panel fits its width.** Long names, routines, tasks and memory files end in an ellipsis instead of pushing the panel sideways, and hovering shows the full text.
- **Long task titles stay inside the Waiting on you strip**, with the full title on hover.
- **A failed answer can be sent again.** If answering a permission card fails, for example because the connection dropped, the card turns clickable again instead of staying grey.

### Contributors

@matthieu-pm

## 0.32.4 · 2026-12-06 · beta · notify

### Improved

- **Subagents get their own faces.** Each one draws as a halftone shape in its own colour, and the shape moves with what it is doing: a breathing dot while it starts, other shapes while it works, its own shape when done, an X when it fails.
- **Browser pages in the side pane sit in its top row.** Each page is a tab beside the others, new tabs open next to the one you're on, and you can drag tabs to reorder them.

### Fixed

- **Ordinary commands no longer show as subagents.** A shell command that ran for a few seconds drew as a bot row and pushed up the Subagents count. Only commands sent to the background count now.

### Contributors

@matthieu-pm

## 0.32.3 · 2026-12-06 · beta · notify

### Fixed

- **Every install gets updates.** There is no stable release yet, so the Beta updates setting is gone and Carbon always checks the beta channel. Before, turning it off meant no updates at all.
- **Settings → Changelog shows the latest release** each time you open it, instead of the list from when the app started.

### Contributors

@matthieu-pm

## 0.32.2 · 2026-12-06 · beta · notify

### New

- **Create your own Atom.** Start a blank Atom with a name, a look and an agent. A fresh install begins with an empty roster, and existing Atoms keep their identities and routines.
- **Reply to an Atom's message.** Each message offers Copy and Reply, and the quote stays with your draft when you switch conversations.
- **Activity and Library beside each Atom.** The conversation's Atom pill slides open its tasks and routines, and a Library that searches its memory, files, links and media.

### Improved

- **Favorite Atoms sit in a grid** above the roster, and both sidebars collapse and resize.
- **Atom conversations read better.** Messages in a row group together, and inline code and links stand out.
- **The Atoms rail icon follows the roster**, showing blocked Atoms first, then active work.
- **Crew avatars are redrawn** as flat shapes with pill eyes, and a finished run you haven't opened spins in place.

### Contributors

@matthieu-pm

## 0.32.1 · 2026-12-06 · beta · notify

### New

- **Pick a look for each Atom** from a set of animated halftone portraits.

### Improved

- **An Atom shows it is working** while it runs tools or thinks, not only while it writes.
- **Titlebar tabs follow your theme.**

### Fixed

- **An Atom no longer looks busy after the local server reconnects.**

### Contributors

@matthieu-pm

## 0.32.0 · 2026-12-06 · beta · notify

### New

- **Atoms.** Always-on assistant and specialist bots that keep running after you quit. Each has its own folder, memory, an endless chat and routines, and can start sessions or hand work to another Atom. Open them from the new rail item above Spaces.
- **Subagents as a card.** Subagents started together draw as one card in the conversation, a lane each with a live status line and their todo progress. Stop all sits in the header, and a lane opens the subagent panel.
- **Figma-style vector editing.** Point editing has an edit bar with Move, Lasso, Paint, Bend, Cut and Erase, and a Points inspector for alignment, mirroring and corner radius. Paint fills or clears the region you click.
  [1 voter](https://carbonhq.sh/roadmap#vector)
- **Save any MP4 to Spaces → Videos**, from an agent's message, the Files view, an Import button, or `carbon video save`.

### Improved

- **Browser-style tabs in the titlebar.** The View, Canvas, Spaces and Issues strips glide between tabs.
- **Canvas zoom is over 100× cheaper per step** on large pages, and vectors stay sharp once a zoom settles.
- **Frame names show on the canvas.** Press one to select and drag its frame. The selection no longer lags a step behind while you pan or zoom.
- **The canvas inspector shows the pinned summary** when nothing is selected.
- **The what's new card shows the release you just installed.**
- **The context meter stays visible during a session's first turn.**
- **The usage card draws whole over the browser page.**

### Contributors

@matthieu-pm

## 0.31.18 · 2026-12-05 · beta · notify

### New

- **See the page the agent is on.** When an agent uses the browser or a canvas, the conversation shows a card with a picture of it. Click the card to open that page or canvas.
- **Rename canvases** from the dashboard, a tab, the editor or `carbon canvas rename`. Open tabs and links follow the new name.
- **Fold groups and frames in the canvas Layers panel.** Arrow keys fold, ⌥-click folds a whole subtree, and Collapse all sits in the header.

### Improved

- **Canvas cards on the dashboard show the first page** instead of a pen icon.
- **Other browser tabs stay usable while an agent records or screenshots one.** Only the agent's tab is covered.
- **A sidebar project's chats fold as one block**, with a fade instead of each row sliding.

## 0.31.17 · 2026-12-04 · beta · notify

### Improved

- **Faster while agents work.** Streaming sessions no longer redraw the whole sidebar and chat on every event, and opening a session paints sooner.
- **A new conversation shows in its project the moment you send it**, before the agent has started.
- **Projects fold with an animation** when you open or close them in the sidebar.
- **Finished secret requests clear themselves** 15 seconds after they settle.
- **The built-in browser supports WebMCP**, so pages can offer their tools to agents.

## 0.31.16 · 2026-12-04 · beta · notify

### New

- **Project icons.** Pick a preset or upload an image for each project in Settings → Profiles. It shows in the sidebar.

### Improved

- **Sidebar hover cards stay shut when you only pass over a row**, and moving toward an open card no longer swaps it. The first card opens faster.
- **The running-agent orb sits on the minimized composer's rim**, so it no longer crowds the chat button.

## 0.31.15 · 2026-12-03 · beta · notify

### New

- **Projects in the sidebar.** Chats sit inside their projects, newest first. A project can hold several folders, and gets an icon, a pin, a hover card and an Edit project dialog.
- **Videos in Spaces.** Browser recordings save to Spaces → Videos, where you can edit them in OpenMotion Studio and watch an agent's edits land live.
- **Carbon Sans.** Carbon has its own typeface across the app, canvas and island, with Japanese and Chinese included. Your font preferences are kept.

### Improved

- **Design tabs light up while an agent uses them**, and fade a few seconds after it stops.
- **The canvas composer matches the browser's**, with the same model, effort, stance and context controls.
- **Filled rail icons** for Automations and Design.

## 0.31.14 · 2026-12-02 · beta · notify

### New

- **A new canvas editor.** Canvases open in a rebuilt editor with rich text, pages, groups and frames, Pen and Pencil, point editing, video, and faster large pages. Ask, comments, paint and tokens work as before.
- **Agents edit canvas layers as code.** `carbon canvas` reads a layer as JSX and writes it back in place, so an agent can change one layer without touching the rest.
- **Download history in the browser.** Downloads save straight to your Downloads folder, can be canceled, and are listed in one history shared across tabs.

### Fixed

- **Canvas edits are kept.** An agent's save no longer overwrites an edit you have not saved yet, and Ask crops keep their pixels.
- **The previewing agent shows its real name** instead of "Agent" while its session loads.

## 0.31.13 · 2026-12-02 · beta · notify

### Improved

- **An activity mark made from the orb.** The working indicator is now Carbon's orb, and its pixels move differently while the agent works, reasons, searches, waits, compacts or retries.
- **Task lists in chat.** Markdown checklists show as checkboxes in replies and in the pinned summary.
- **Shortcuts reach web apps in the browser.** A page open in the browser pane now gets ⌘-shortcuts such as ⌘G, ⌘D and ⌘⇧Z before Carbon does. ⌘W, ⌘T, ⌘⇧T, ⌘N and ⌘Q still belong to Carbon.
- **A tidier rail.** The rail now runs Home, Spaces, Automations, Design, Issues, with new icons for Automations and Design.

### Fixed

- **Add context menu.** The composer's Add context menu is wide enough for its rows again, so they no longer wrap.

## 0.31.12 · 2026-12-01 · beta · notify

### Improved

- **Refined orb logo.** The app icon and the Carbon mark inside the app drop the disc behind the orb's pixels, and use the same pixel pattern in light and dark.

## 0.31.11 · 2026-12-01 · beta · notify

### Improved

- **New app icon.** Carbon's Dock icon now uses the orb mark.
- **Icons for custom prompts.** Pick an icon for each custom prompt button above the composer in Settings → Composer.

### Fixed

- **Google passkey sign-in.** Signing in with a passkey in the browser no longer crashes Carbon.

## 0.31.10 · 2026-12-01 · beta · notify

### New

- **Repeat automations through the day.** An automation can now run every 5 minutes to every 12 hours from a start time. Pick the stance it runs under, so an unattended run no longer stops at its first approval card.
- **Manage automations from the CLI.** Agents can schedule prompts with `carbon automation new`, then list, edit, run, pause, resume and remove them.

### Improved

- **Open Automations with ⌘Y.** The shortcut works from anywhere and shows in the rail's tooltip.
- **New Carbon logo.** The app now uses the orb mark.

### Fixed

- **Claude plan after an upgrade.** The usage card and Accounts page now show your current plan, such as Max, rather than the plan you had at login.

## 0.31.9 · 2026-11-30 · beta · notify

### New

- **Schedule prompts with Automations.** Run a prompt once or on a recurring schedule. Each run opens a fresh session, and you can review its result in run history.
- **Edit browser recordings in Spaces.** Save a recording from chat, trim it in the video editor, and export an MP4. You can restore an earlier edit and keep the original recording.

### Improved

- **Work with Canvas selections.** Drag a box or Shift-click to select multiple layers. Group them, wrap them in frames, edit shared properties, or export the selection as PNG, SVG, or PDF.
- **Navigate slide decks.** Use the vertical thumbnail rail to move between slides while editing in Spaces.

### Fixed

- **Agent discovery on first launch.** Carbon now refreshes the ACP agent catalog when you open it with a fresh profile.

## 0.31.8 · 2026-11-30 · beta · notify

### New

- **Import designs into Canvas.** Bring in Figma frames as editable layers, turn HTML into layer groups, or add a React layer.
- **Export canvas work.** Save a PNG or PDF, capture a screenshot, or export layers as JSX with computed CSS and image files.
- **Discuss a design in place.** Reply to canvas comments, resolve a thread, and find resolved discussions again.
- **Generate images on a canvas.** Choose an installed agent, review the generation details, and place the resulting image on the canvas.

### Improved

- **Edit layers and pages.** Duplicate layer groups, style individual text ranges, reorder pages, and organize them with icons and dividers.
- **Design with the CLI.** Agents can inspect a layer tree, look up fonts on the canvas server, apply styles in batches, and consult the built-in canvas design guide.
- **Answer Codex questions in chat.** Clarifying questions sent while Codex keeps working now appear as answerable cards.

## 0.31.7 · 2026-11-29 · beta · notify

### New

- **Draw and exchange vectors in Canvas.** Use the Pen and Pencil tools, edit vector paths, and import or export SVGs.
- **More controls for frames and layers.** Edit layout grids, fills, strokes, and effects in the redesigned inspector. The toolbar groups tools and includes media import.
- **Canvas controls for agents.** The updated CLI lets agents add shapes and vectors, draw on a board, and edit inspector properties. Open Design with Command–Shift–B.
- **Codex questions in chat.** Answer clarifying questions in the conversation and continue the same turn.

### Improved

- **Canvas chat and annotations.** Canvases created in a session open beside the conversation. The canvas composer uses the same controls as chat, and Ask captures annotations for the agent.
- **Tasks and generated images.** Agent task lists stay current in the conversation, and generated images appear in chat.
- **Crew and sidebar.** Crew members have distinct avatars, and collapsed sidebars open on hover from any page.

### Fixed

- **Carbon Island.** Old panels close after an update, and notification chimes follow the Sounds setting.
- **Subscription usage.** Usage cards hide agents you have disabled.

## 0.31.6 · 2026-11-28 · beta · notify

### New

- **Edit a canvas beside chat.** Open a linked canvas from the conversation summary to draw or edit while keeping your draft in place. The canvas shortcut opens the one you used most recently.
- **Open Design from the left rail.** Use the full Design workspace for layers and the inspector. Select Home to return to your previous conversation or draft.

## 0.31.5 · 2026-11-26 · beta · notify

### New

- **Floating composer on every tab.** Outside Chat, the session's composer floats as a card in the lower right, over Files, Changes and the browser too. Fold the conversation in and out from its title, resize it from the top and left edges, or minimize it to a round chat button. Its menu renames, pins, forks, settles or deletes the session, copies its ID, folder or branch, and opens it in another app.

## 0.31.4 · 2026-11-26 · beta · notify

### New

- **Browser annotations in Ask.** Click an element or drag over an area, then add a note. You can review the screenshots and edit your notes in the composer before sending them to the agent.
- **Sounds switch.** Turn interface sounds on or off in Settings → Personalization, the new name for Appearance.

### Fixed

- **Grouped tool counts.** When a group gains another tool call, its new count displays cleanly without the previous count showing underneath.

## 0.31.3 · 2026-11-26 · beta · notify

### New

- **Canvas markup and comments.** Draw on a canvas freehand and send pinned comments to the chat.
- **Canvas commands for agents.** Agents can create and edit canvases and drive the Design workspace with `carbon canvas`. They can build a frame on the open board as a preview before saving it.

### Improved

- **Faster canvases.** Large canvases pan, zoom and edit faster.
- **Design composer.** The composer floats over the canvas in the Design workspace.
- **Browser toolbar.** The Coding browser has a cleaner toolbar.

### Fixed

- **Canvas comments and recovery.** Comment snapshots capture the right area, and pending canvas edits survive a reconnect.

## 0.31.2 · 2026-11-21 · beta · notify

### New

- **Coding session terminals.** Open a shell from the top rail. Use + to open another terminal, or expand a terminal into full view. Shells keep running when you hide the view or quit the app with sessions running.
- **Session tools in the top rail.** Open Changes, Pinned Summary and other session tools as tabs beside the terminal. Move Changes into full view to give the diff more room.

### Improved

- **Canvas controls.** Show or hide the controls from the top rail. They open on first use and remember your choice.
- **Subscription usage.** The dashboard and usage popover show providers that report an allowance.

## 0.31.1 · 2026-11-20 · beta · notify

### New

- **Design workspace.** Create project canvases with frames, rectangles and text. Use the layer inspector to edit them and share styles with theme tokens.
- **Slide decks in Spaces.** Create, edit and present slides, or export them to PowerPoint. Agents can create decks with `carbon pages create-deck`.
- **Images in Spaces.** Browse generated images and Page attachments, upload images, and open the Page or session an image came from.

### Improved

- **App updates.** See download progress in the navigation rail, even with the sidebar collapsed. Carbon checks again after waking when an update check is due.

## 0.31.0 · 2026-11-19 · beta · notify

### Improved

- **Agent setup.** The bundled CLI lists available harnesses, models and controls.
- **Session recovery.** Interrupted turns retain their outcome. Reconnecting to a large conversation restores recent activity with bounded memory use.

### Changes since beta.7

- Managed Preview and browser Inspect are no longer available in this build. The built-in browser and Spaces remain available.

## 0.30.0-beta.7 · 2026-11-16 · notify

### New

- **Managed previews.** Start and stop a task's development server from Carbon,
  then open its preview in the built-in browser.
- **Browser Inspect.** Select elements in the browser and add them to the
  conversation as context for an agent.

### Improved

- **Agent connections.** Coding agents share Carbon's MCP connections and login
  state. The CLI reports available harnesses, models and controls.
- **Carbon identity.** Updated logo and macOS app icon.

### Fixed

- Sending or creating a task can safely retry without duplicating it.
- Agent messages survive a restart, and delegated work returns its completion
  result to the parent task.
- Interrupted turns keep their outcome after restart. Reconnecting large
  conversations uses bounded replay and memory.

### Release scope

- Carbon Canvas remains disabled. Spaces stays available.

## 0.30.0-beta.6 · 2026-11-15 · notify

### New

- **More coding agents.** Run ACP-compatible agents through Carbon, with model
  choices, permission requests, session recovery and tool activity.
- **Secret hand-offs.** Give an agent credentials through a dedicated card for
  an approved command, env file or browser form. Secret values stay out of the
  conversation and CLI arguments.
- **Create issues in a conversation.** Describe a Linear or GitHub issue in
  Tasks, review and edit its details, then create it from the inline card.
- **Saved issue views.** Keep useful issue filters in the sidebar and return
  to them with keyboard shortcuts.

### Improved

- **Profile switching.** Switch profiles from the sidebar footer, choose an
  icon and use the new profile colors.
- **Pinned summary.** Drag sections into the order that suits your work.
- **Agent guidance.** Updated bundled instructions explain current CLI
  capabilities, remote commands and protocol compatibility.

### Fixed

- Issue drafts keep edits across refresh, reconnect and fork. Stale saves are
  rejected, and interrupted issue creation can recover without creating a duplicate.

## 0.30.0-beta.5 · 2026-11-13 · notify

### New

- **Spaces.** Write Markdown Pages, organize documents by project and use them
  as context in tasks. Spaces is available from the rail on new and existing installs.
- **Home dashboard.** Start a task from the home composer and see activity,
  usage and project progress together, including settled sessions.
- **Shared skills.** Share a skill with every agent from Settings, and manage
  shared skill names and locations in one place.

### Improved

- **Crew in the pinned summary.** See active crew members and completed member
  avatars beside the task summary. Open their conversations directly.
- **Agent avatars.** Subagents and crew sessions have distinct bot avatars.
- **Activity.** Blue activity squares and token spending make recent work
  easier to read.
- **Carbon dark.** A background photo shows through the content cards, with
  matching surfaces across new tasks and Spaces.
- **Session branches.** Session details follow branch changes as work moves.

### Fixed

- The new-task composer stays in place when a harness update appears.
- Codex sessions recorded with zero tokens are recounted in activity totals.

## 0.30.0-beta.4 · 2026-11-11 · notify

### Fixed

- **Mac connection after installation.** Carbon asks you to move it to Applications
  before running from an installer or temporary macOS location. Its background
  server no longer gets registered to a disk image that disappears after ejecting.
- **Background server recovery.** A stopped login job pointing to an old app can
  be replaced without waiting for a connection it cannot answer. Initial
  registration and reloads retry if launchd is still unloading the old job.
- **Older CLI installations.** A previous CLI server sharing the app’s data
  folder is retired after it exits idle, so the two services cannot compete.
  Headless servers configured with their own data folder stay separate.

## 0.30.0-beta.3 · 2026-11-11 · notify

### New

- **Navigation rail.** Home, Issues, usage and Settings have their own rail.
  Move between views with Back and Forward, and keep issue tabs open beside
  your sessions.
- **Remote MCP servers.** Add and manage remote MCP servers from Settings.

### Improved

- **Issue details.** Linear issues show relations, sub-issues and cycles.
- **Profiles.** File a project into a profile from the project controls.
- **Appearance.** Set interface and code font sizes separately. Permission
  choices use clearer icons and keep Bypass visibly red.
- **Task progress.** The pinned summary shows the agent's current task list.
- **Context breakdown.** The pinned summary's Context window section now shows
  what fills a Claude Code session's context: messages, tools, system prompt,
  skills, memory files, the compaction reserve and the room left.
- **Pinned summary rail.** With the right panel closed and room beside the
  chat, the pinned summary docks on the right as a full-height rail. Otherwise
  it floats over the chat. Opening or closing it no longer moves the chat.

### Fixed

- Tabs keep their state when switching views.
- Floating sidebar rows stay mounted while the sidebar is hidden.
- The transcript scrollbar stops at the summary rail.
- Browser tabs use the Carbon logomark when a page has no favicon.

## 0.30.0-beta.2 · 2026-11-07 · notify

### New

- **In-app beta updates.** Turn on Beta updates in Settings → About to receive
  new betas without downloading another installer. Carbon downloads the update
  and offers to install it once no session is mid-turn.

### Improved

- Website download buttons start the macOS installer directly and keep the
  homepage open. The published beta is available until a stable installer ships.
- The website labels the download as a beta and uses icons that follow the
  browser's light or dark appearance. The site and docs now use carbonhq.sh.
- About keeps GitHub support and feedback links without the personal author
  credit or direct-message button.

### Fixed

- Skills appear in Settings without waiting for pi to start. The list stays
  usable while pi discovers additional skills, and saving no longer waits for
  that discovery.

## 0.30.0-beta.1 · 2026-11-07

### New

- **macOS beta installer.** Download the universal `.dmg` for Apple silicon and
  Intel Macs from the [GitHub beta release](https://github.com/matthieu-pm/carbonhq/releases/tag/v0.30.0-beta.1).
  This beta is ad-hoc signed and not notarized by Apple. macOS may block it on
  first launch.
- **Browser tabs before a task starts.** Open tabs from New Task and carry them
  into the session when you send the first prompt.
- **MCP server settings.** Add, edit, enable and remove MCP servers in the agents'
  own configuration files. See which agents use each server and check connection
  status where the agent reports it.
- **Skill management.** Create skills, import folders with their support files,
  and edit, rename or remove them from Settings. Built-in and Carbon-managed
  skills open read-only.
- **Pinned conversation details.** Keep the workspace, branch, changes, pull
  requests and subagents beside the chat. Choose which sections to show; smaller
  windows open the same details in a popover.
- **Conversation sources.** Find attachments, links, web searches, pages and MCP
  servers used in the conversation, including work done by subagents, in the
  pinned summary.
- **Edit the latest sent prompt.** Replace and replay verified text-only Codex
  turns in the same chat. Turns with tool activity, attachments or file changes
  remain blocked.
- **MCP mentions.** Type `$` to pick an available MCP server and ask the agent to
  use its tools. Mentions stay visible as chips in the sent message.
- **Subscription usage counters.** Check remaining usage for Claude Code, Codex
  and Grok from the sidebar. See each available limit's percentage remaining and
  reset time, plus a combined remaining indicator. Refresh the counters or open
  account settings from the same popover; unavailable or stale usage is marked.
- **Linear updates from sessions.** Agents can comment on issues and change their
  status through `carbon issue comment` and `carbon issue status`, using the
  account connected in Carbon.

### Improved

- Carbon branding now appears across the app, website and docs.
- Choose installed fonts for the interface and chat.
- The branch picker refreshes from GitHub, includes remote-only branches and
  hides local branches whose upstream was deleted. Picking a remote branch
  creates a local branch that tracks it.
- Copy sent messages and completed agent responses from their hover actions.
- Open the slash-command picker partway through a prompt and replace just the
  command you are typing.
- The New Task composer is centered in the available column. Sidebar and sheet
  changes respond without transition animations.

### Fixed

- Codex MCP tool approvals appear in the permission card and receive the correct
  response, so approval requests no longer leave a turn waiting.
- A pending GitHub review no longer hides the PR panel. Unsubmitted reviews and
  draft comments stay off the posted timeline.
- Picking a slash command mid-prompt preserves surrounding paths and newlines.
- MCP mentions discover configured servers reliably and keep their chips when
  messages are rendered.
- The right panel stays closed until a session is selected.
- Long file names no longer overlap added and removed line counts in Changes.
- Opening a URL in a build without the built-in browser shows an availability
  message instead of an unknown-command error.

## 0.29.17 · 2026-11-03

### New

- **The `carbon` CLI comes with the app.** Carbon keeps `~/.local/bin/carbon` up
  to date on every launch, so there's nothing to install or update by hand.
- fx sessions can be forked.

### Improved

- ⌘U updates the agent's CLI from the new-task composer when an update is
  available.
- fx shell commands show their whole output.

### Fixed

- Fast mode is off for Opus 4.8, where Claude Code has retired it.
- Session titles no longer run to the sidebar's edge with overlay
  scrollbars.

## 0.29.16 · 2026-11-02

### Improved

- Every Carbon server reaches other machines on its own, so
  `carbon --machine` works from a Linux server and with the app closed.
- The Island uses far less CPU: it stops animating at rest and when it's
  out of sight.

## 0.29.15 · 2026-11-01

### New

- **Sessions on other machines.** Agents can reach sessions on servers you
  added with `carbon --machine <name>`, and `carbon session ls --machine all`
  lists them all.

### Improved

- The agent keeps its own browser tab, so clicking or duplicating tabs no
  longer moves its work into yours.
- Prompts queued from the Island or `carbon session send` show up in the chat
  right away.
- Double-click selects a whole bit of inline code in the chat.
- Esc dismisses the Island's done pill.
- The Island's lens is a grey smoked glass, expanded is its default layout,
  and its card has a thin outline so it shows on black.

## 0.29.14 · 2026-10-30

### Improved

- Images in a session show up in the Island's transcript.

## 0.29.13 · 2026-10-30

### New

- **Transcript in the Island.** The Island shows the pinned session's latest
  turns above the input. Scroll up for more, or pinch to hide it.

### Improved

- Remote sessions open much faster on slow links: transcripts and
  screenshots are compressed, kept and fetched only when new.
- The Island's recording orb grows in place and looks like glass.
- A newer update is still found after one is ready to install.

## 0.29.12 · 2026-10-28

### Improved

- Browser and Files tabs come back after quitting Carbon or installing an
  update. Browser tabs load when you open them.

### Fixed

- Settings no longer flashes a blank window the first time it opens.
- Clicks pass through the open Island again after a screenshot.
- Shortcuts the Island doesn't use reach the app underneath on the first
  press.

## 0.29.11 · 2026-10-27

### Improved

- Claude Code's model picker lists previous model generations, each with its
  own effort levels and fast mode.
- A PR opened or a commit pushed mid-turn shows up in the PR tab and sidebar
  right away.

### Fixed

- Keyboard shortcuts work again after closing a browser tab, without a click.
- Shift-to-draw keeps drawing over the browser after the first stroke.
- The Island comes back after the Mac wakes, even over a fullscreen app.
- ↑ and ↓ in the Island only open the session list from the main input.

## 0.29.10 · 2026-10-27

### New

- **Fork Codex sessions.** Codex sessions now fork like Claude Code ones.
- Codex and Grok take images in your prompts.

### Improved

- GPT-6.1 Sol is the default Codex model. Haiku 5.5 and Sonnet 5.5 join
  the Claude Code list.
- Changing a Codex session's model, effort, mode or fast mode takes effect
  on the next turn without restarting the agent.
- fx fast mode is set per session and can change mid-session. Carbon no
  longer writes it into your fx settings.
- Stop now ends Grok background tasks and subagents.
- When Claude Code switches to a fallback model, the transcript says so
  and the model picker follows.

### Fixed

- fx sessions open again on fx 0.0.14.
- Stop no longer leaves a Claude Code turn stuck in progress, and neither
  does an agent that quits mid-turn.
- pi commands like `/mcp` no longer leave the session working forever.
- The Island stays on every desktop after switching Spaces.

## 0.29.9 · 2026-10-26

### Improved

- **Edit the buttons behind the composer.** Settings → Composer lets you
  rename them, change their prompts, and add your own.
- Usage analytics now also count browser pages you open (local or a
  website, never the address), Island use, and sessions on remote
  machines.

## 0.29.8 · 2026-10-26

### Improved

- **Reopen a closed tab with ⌘⇧T.** It works for browser pages, files and
  the Diff view.
- Settings no longer has an analytics switch, and a choice saved there is
  no longer read. Set `CARBON_NO_ANALYTICS` before starting Carbon to turn
  usage reporting off.

### Fixed

- The Island shows over fullscreen apps again.

## 0.29.7 · 2026-10-23

### Fixed

- The Island no longer crashes when it closes right after a send.
- A message sent from the Island is no longer followed by an old
  "done" alert for that session.

## 0.29.6 · 2026-10-23

### Fixed

- The Island shows on every desktop and over fullscreen apps again,
  instead of sometimes staying on one desktop.

## 0.29.5 · 2026-10-23

### Improved

- **Duplicate a browser tab.** It's in the tab's right-click menu.
- The Chat tab shows the working orb while you're on another view.
- A link opened in the browser shows its address straight away, with a
  load line under the toolbar while the page loads.
- Sending from the Island says Sent at once, and answering a card plays
  the send sound.

## 0.29.4 · 2026-10-22

### Fixed

- After an update, the Island restarts on the new version when Carbon opens,
  instead of running the old one until you quit it.

## 0.29.3 · 2026-10-22

### Improved

- **The Island opens on the session you're looking at in Carbon.** Click its
  title for the task list; ⌘⏎ opens a finished session.
- **Answering a card in the Island says what happened.** It shows
  Allowed, Denied or Sent, and a send plays a soft sound.
- The first share link on a machine no longer waits minutes to set up.

### Fixed

- Carbon no longer quits when the Mac goes to sleep.
- Esc no longer takes the window out of fullscreen.
- A question from a stacked crew session shows whole, not in a tiny scroll.
- Dictation's start tone plays before the sound mutes.
- The pair dialog's QR code stays inside its box.

## 0.29.2 · 2026-10-21

### Improved

- **The Island tells you when a session is done**, in place of Carbon's
  banner. Alerts wait while you're typing in it, and ⌘S saves a draft.

### Fixed

- Dictation closes the mic when the Mac sleeps, so other apps can
  still record. A recording cut short by sleep offers Retry.
- Queuing a prompt no longer folds away a tool that is still running.
- Arrow keys keep switching Settings tabs past Shortcuts.

## 0.29.1 · 2026-10-21 · notify

### New

- **Carbon Island.** A composer that floats over every app. Tap Control
  to open it, tap again to dictate. Change the key or turn it off in
  Settings → Island.

  ![](changelog/carbon-island.png)
- **Screenshots in the Island.** ⌘⇧2 grabs part of the screen into
  your prompt. Hold Shift while dictating to draw on the screen.

### Improved

- **Dictation is faster.** Pauses are trimmed before the model reads
  the audio, and streaming models (Parakeet Unified, Nemotron)
  transcribe while you talk, so stopping takes a fraction of a second.
- **Jump to session is ⌥ + digit**, so tapping Control no longer
  flashes the badges.

## 0.28.1 · 2026-10-16

### Improved

- **Public addresses stay the same across restarts.** Remote access and
  share links now run through OpenTunnel, so a server keeps its address
  when it restarts, and the relay sees only encrypted traffic. Pairs
  with CLI 0.12.1.
- **Issues page fits its rows to the list.** Opening the details pane no
  longer crushes titles. ↑/↓ step through issues, Return opens one, and
  ⌘E toggles the pane.
- **Sessions on a merged PR stay under Merged** unless they need you.

### Fixed

- Shared Next.js dev servers load their JavaScript.
- Switching projects quickly with the swipe or the chords no longer
  lags.

## 0.28.0 · 2026-10-16 · notify

### New

- **Sessions keep running when Carbon quits.** They run in a background
  server on this Mac now. Quit offers Quit, or Quit and stop sessions.
  macOS shows a "Background item added" notice once; it is Carbon's
  server, listed under Login Items.
- **Run sessions on your own servers.** Settings → Servers adds one from
  an SSH line, or by address and token. Its projects join the sidebar
  and its sessions run there, with a browser of their own. Carbon can
  install itself on the server, clone a GitHub repo there, and reach it
  without SSH through `carbon server tunnel on`. A Mac with no Carbon app
  can be a server too, and Remote access shares this Mac with another.
- **Update servers from the app.** A server row says "Update available"
  when a newer release is out on its channel. Update installs it, and
  the server restarts once its agents finish. Join beta in the row's ⋯
  menu. A server on a CLI older than 0.12 needs one `carbon update` by
  hand first. Pairs with CLI 0.12.0.
- **The sidebar groups sessions by stage.** Needs you, unread and idle
  first, then open PRs, running checks and merged, across every
  project.
- **Jump to a session with ⌃ and a digit.** Hold ⌃ and the first ten
  rows show 1–0. Settings → Shortcuts changes the modifier and now has
  a search field.
- **Swipe to switch projects.** A two-finger swipe over the sidebar
  steps the project filter. Over the side panel it steps the tabs.
- **Tabs in the titlebar.** Chat, Diff, Files, browser pages and open
  files are one draggable tab row: ⌘1–⌘9 by position, ⌘T new tab, ⌘W
  closes.
- **Save a task without starting it.** ⌘S on a new task saves it as a
  draft, in a sidebar view of its own. Agents can make them with
  `carbon draft`.
- **Set sessions aside.** Row menu → Set aside; rows untouched for three
  days go on their own. Any message brings one back.
- **A session continues when its usage limit resets.** A Claude Code
  turn stopped by the limit sends `continue` a minute after the reset.
  The notice above the composer says when, and Cancel turns it off.
- **Links in a transcript open in Carbon's browser.** ⌘-click still leaves
  for the system browser.
- **Browser history.** Each session remembers the pages its browser
  visited: the empty tab lists them and the address bar suggests
  matches.
- **See when the agent drives a browser tab.** The tab glows and its
  icon says what the agent is doing.
- **GitHub sign-in from the app.** Settings → Accounts has a GitHub row
  for this Mac and every server.
- **The CLI reads noun-verb now.** `carbon session new|ls|send`,
  `carbon server install|start|tunnel`, `carbon machine add|ls|rm`,
  `carbon share start|stop|ls`. Old spellings still work.

### Improved

- A long running turn folds its older rows behind a live "N tool calls"
  line and keeps the newest five on screen.
- The Changes tab keeps the last diff when a turn only answers a
  question.
- Remote sessions take attachments, up to 100MB each.
- A remote server that is down shows Reconnecting… above the composer,
  with Try again, and a silent connection is dropped and retried.
- A localhost link from a remote session opens the server's port,
  forwarded over SSH.
- The default appearance follows the system; ⌘⌥L toggles light and dark.
- ⌘⇧↑/↓ opens every session it steps to, and a ⋯ button on each row
  opens its menu.
- Starting a task in another project moves the sidebar's filter to it.
- The quit dialog puts Quit first, so ⌘Q then ⏎ quits and leaves
  sessions running.
- Settling or deleting a session removes its browser profile.
- Chromium updated to 154.0.8037.98.

### Fixed

- Typing in the composer could crash the app and leave the window
  empty. It no longer does, and a crash now shows a Reload button.
- Notification banners no longer pin the CPU.
- Switching from the Browser tab to Chat no longer blanks the page area.
- A video player no longer appears for a path that is not a recording.

## 0.28.0-beta.3 · 2026-10-15 · notify

### New

- **Update servers from the app.** A row in Settings → Servers says
  "Update available" when a newer release is out on that server's
  channel. Update installs it, and the server restarts once its agents
  finish. The ⋯ menu has Check for updates and Join beta. Restart to
  update offers to update your servers too. A server on a CLI older than
  0.12 needs one `carbon update` by hand first. Pairs with CLI
  0.12.0-beta.1.
- **The sidebar groups sessions by stage.** Needs you, unread and idle
  first, then open PRs, running checks and merged, across every
  project.
- **Jump to a session with ⌃ and a digit.** Hold ⌃ and the first ten
  rows show 1–0. Change the modifier in Settings → Shortcuts, which now
  has a search field.
- **Swipe to switch projects.** A two-finger swipe over the sidebar
  steps the project filter. Over the side panel it steps the tabs.
- **Attachments on remote sessions.** Files upload to the server as you
  add them, up to 100MB each.
- **See when the agent drives a browser tab.** The tab glows and its
  icon says what the agent is doing.

### Improved

- The `carbon` CLI follows the app's update channel when the app updates.
  Leaving beta never downgrades it.
- A remote server that is down shows Reconnecting… above the composer,
  with Try again. The transcript loads once the server is back. A
  connection that goes silent is dropped after 45s and retried.
- A localhost link from a remote session opens the server's port,
  forwarded over SSH.
- Starting a task in another project moves the sidebar's filter to it.
- A remote project dragged in Settings → Spaces stays where you drop it.
- Settings → Appearance shows the light/dark chord.

### Fixed

- Typing in the composer could crash the app and leave the window
  empty. It no longer does, and a crash now shows a Reload button.
- A video player no longer appears for a path that is not a recording.
- Leaving the drafts view closes the open draft.

## 0.28.0-beta.2 · 2026-10-13

### New

- **Browser history.** Each session remembers the pages its browser
  visited: the empty tab lists them and the address bar suggests
  matches.

### Improved

- A long running turn folds its older rows behind a live "N tool calls"
  line and keeps the newest five on screen.
- The Changes tab keeps the last diff when a turn only answers a
  question, and reads "Latest changes".
- The quit dialog puts Quit first; Quit completely is a quieter link,
  so ⌘Q then ⏎ quits and leaves sessions running.
- The side panel always has its Browser tab.
- Settling or deleting a session removes its browser profile.
- Chromium updated to 154.0.8037.98.

### Fixed

- The thinking orb no longer shrinks beside a long line.

## 0.28.0-beta.1 · 2026-10-12 · notify

### New

- **Sessions keep running when Carbon quits.** They run in a background
  server on this Mac now. Quit offers Quit, or Quit and stop sessions.
  macOS shows a "Background item added" notice once; it is Carbon's
  server, listed under Login Items.
- **Reach a server without SSH.** `carbon server tunnel on` on a Linux
  server gives it a public address; add it in Settings → Servers by
  address and token. A server added over SSH keeps that address and
  falls back to it when SSH is down.
- **Share this Mac.** Remote access on the This Mac row in Settings →
  Servers puts the same address in front of this Mac, so another Mac
  connects to it.
- **A Mac with no Carbon app can be a server too.** `carbon server install`
  on it, then add it from another Mac. Runs while that user is logged in.
- **The CLI reads noun-verb now.** `carbon session new|ls|send|rename|stop|settle|set-aside`,
  `carbon server install|start|stop|tunnel`, `carbon machine add|ls|rm` for
  the app's server list, `carbon share start|stop|ls`. Old spellings
  still work. Pairs with CLI 0.11.0.
- **A session continues when its usage limit resets.** A Claude Code
  turn stopped by the limit sends `continue` a minute after the reset.
  The notice above the composer says when, and Cancel turns it off.
- **Links in a transcript open in Carbon's browser.** Click opens the page
  in the Browser view; ⌘-click still leaves for the system browser.
- **Tabs in the titlebar.** Chat, Diff, Files, browser pages and open
  files are one draggable tab row: ⌘1–⌘9 by position, ⌘T new tab, ⌘W
  closes.
- **Set sessions aside.** Row menu → Set aside; rows untouched for three
  days go on their own. Any message brings one back.
- **Drafts have their own sidebar view.** Toggled beside settled;
  right-click to delete.
- **GitHub sign-in from the app.** Settings → Accounts has a GitHub row
  for this Mac and every server.

### Improved

- The default appearance follows the system; ⌘⌥L toggles light and dark.
- ⌘⇧↑/↓ opens every session it steps to.
- A ⋯ button on each sidebar row opens its menu.
- A session tag in a sent prompt is a button that opens that session.
- A fresh Linux server puts `~/.local/bin` on PATH, so its console finds
  `carbon`, `gh` and `claude`.

### Fixed

- Notification banners no longer pin the CPU; each times out after a
  minute.
- Switching from the Browser tab to Chat no longer blanks the page area.

## 0.27.0-beta.2 · 2026-10-07

### New

- **Add a server from one SSH line.** Paste how you reach it and the
  app opens the connection, reads the token itself, starts a stopped
  server, and says what is wrong in plain words: an unknown host key,
  a refused key, a password wanted, or Carbon missing.
- **Install Carbon on a server from the app.** Install it, pick what to
  install, and see the logins left to do.
- **Attach a project by picking one of your GitHub repos.** Carbon clones
  it, on a server or on the Mac.
- **Agents on a server get a browser of their own.** Their screenshots
  and recordings show in the transcript, and the Browser tab lists a
  server's dev servers and opens them through a forwarded port.
- Pairs with `carbon` 0.10.0.

## 0.27.0-beta.1 · 2026-10-06

### New

- **Connect to your own Carbon servers.** Settings → Servers adds one by
  address and token. Its projects join the sidebar and the project
  picker, marked with the server's name, and its sessions run there.
  Pairs with `carbon` 0.9.0, which installs a server on Linux in one line.
- **The header names the server** a remote session runs on:
  `server / project / title`.
- **A server that drops shows dimmed** in the sidebar, and picks up
  where it left off when it reconnects.
- **Save a task without starting it.** ⌘S on a new task saves it as a
  draft under its project in the sidebar. Open it to keep editing, or
  send it to start the session. Agents can make them too with
  `carbon draft`.

## 0.26.0 · 2026-10-01

### New

- **Rename a session from its header.** Double-click the title. A
  name you give it is kept, and no generated title replaces it.
- **Type or paste from anywhere.** A key or ⌘V pressed while focus
  is on the transcript, the sidebar or a panel lands in the composer.
- **Pick several issues from the `#` list.** ⌘-click or ⌘⏎ adds one
  and keeps the list open. Tagged issues show a check.
- **Rearrange the split view by dragging a pane's header.** Drop it on
  a pane to swap the two, or on an edge to move it.
- **Screenshots and recordings show on a finished turn** without
  opening its tool calls. Several draw as tiles that open the
  lightbox, which now plays video.
- **Filter GitHub issues by type** on the Issues page.
- **⌘⌥E moves the side panel** between left and right.
- **⌘⇧←/→ steps browser tabs.** ⌘⇧[ ] does too in the Browser view
  while the side panel is shut.
- **Agents can zoom the browser** with `carbon browser zoom`. Needs
  `carbon` 0.8.0, which updates itself.

### Improved

- **The side panel hides in Diff and Files** as it does in Browser.
  ⌘E brings it back, and Chat restores it.
- **Stepping sessions with ⌘⇧↑/↓ is quicker.** The rows either side
  load ahead, and a held chord opens only the row it stops on.
- **Running subagents draw their own orb.**
- **The browser runs Chromium 154.** It downloads once on first launch.
- **Agents hide review sessions by default.**

### Fixed

- **A question card keeps its answers** when you switch session and
  come back.
- **The composer keeps focus while an agent drives the browser.**
- **⇧⏎ in a long draft scrolls the new line into view.**
- **Command colour goes once the command is deleted.**
- **Long sessions no longer wobble** while older turns load.
- **Paired keys in shortcut hints**, like `[ ]`, no longer touch.

## 0.25.2 · 2026-09-30

### Improved

- **New thinking orbs.** The working indicators are redrawn in the
  text colour, so they read the same on every theme and in both
  modes. Background tasks get their own spiral.

## 0.25.1 · 2026-09-26

### Fixed

- **The browser follows its pane when the side panel is on the left.**
  Collapsing or resizing the sidebar left the page drawn where the
  pane used to be.

## 0.25.0 · 2026-09-26

### New

- **Hidden sessions for reviews.** A session started with `carbon new
  --hidden` stays out of the sidebar and shows only in the crew beside
  the session that started it. Right-click it there to show it in the
  sidebar. Agents hide review sessions by default. Needs `carbon` 0.7.0,
  which updates itself.
- **The side panel can sit on the left.** Settings › Appearance ›
  Panel side.
- **The side panel remembers its width per session.**
- **Drag to reorder tabs** in the Browser and Files views.
- **Grok Build takes a message mid-turn** into the turn it is running,
  instead of holding it until the turn ends.

### Improved

- **On a 14" screen with the side panel open, the crew sits under the
  chat** instead of squeezing in beside it.

### Fixed

- **Leaving the Browser view gives the side panel back** if arriving
  there closed it.
- **A session opened from a notice moves the sidebar's project filter**
  so its row is visible.
- **Merging a PR keeps the panel on the PR tab.**
- **Tooltips no longer stick** after closing the project or permission
  menu.

## 0.24.0 · 2026-09-25

### New

- **Agents can record the browser.** `carbon browser record start` and
  `record stop` save an MP4 that plays inline in chat, so checking a
  feature is watching a video. Typing, hover and animation are captured.
  Needs `carbon` 0.6.0, which updates itself.
- **Device sizes in the browser.** Pick a device from the icon's menu,
  set a responsive size and save it, rotate any device. MacBook Pro 14
  and 16, 1080p and 4K are new presets.
- **⌘R reloads the browser page and ⌘T opens a new tab.**
- **The Files view plays videos** (mp4, m4v, mov, webm).
- **Drag to reorder projects and spaces** in Settings → Spaces. The
  sidebar and the composer's project picker now keep that order.

### Fixed

- **fx lists the newest Codex and grok models**, read from fx itself.
- **Browser tabs show their favicons** again.
- **`/compact` on a resumed Claude Code session stays busy** until it
  actually finishes.
- **A file the Files view can't show says why**, instead of "Not text".
- **Answering a card in the crew column keeps you on the parent session.**

## 0.23.7 · 2026-09-24

### Improved

- **Faster everywhere.** Streaming a reply no longer redraws the whole
  app per token, long sessions open on their newest turns and load the
  rest as you scroll, and the app starts sooner.
- **Quieter in the background.** An idle Carbon barely touches the CPU:
  PR checks pause while the window is hidden, the browser stops ticking
  when no tab is open, and git is no longer run on every agent event.
- **One busy session no longer stalls the others.** Restarting an agent
  in one session used to hold up Stop and sends everywhere else.

### Fixed

- **The window opens at the size and place you left it.**
- **The crew column fits a narrow window.** When there is no room beside
  the chat it starts hidden, and ⌘⇧C draws it under the transcript.
- **Background task rows no longer scroll under the Stop all bar.**

## 0.23.6 · 2026-09-23

### Fixed

- **Codex, fx and grok no longer hang on a permission question after a
  restart of the agent.** The sidebar turned yellow and the sound
  played, but no card appeared to answer.
- **Model, effort and mode picks stick to their session.** Leaving a
  session keeps unsent picks, and picks inside one no longer change the
  new-task defaults.
- **A pick made mid-turn applies to the prompt you queue behind it.**
  Codex locks these controls mid-turn instead, since it can't honour them.
- **pi switches model and effort without restarting the agent.**

## 0.23.5 · 2026-09-23

### New

- **Paste images and files into the composer.** A copied file arrives as
  an attachment, the same as dropping it in.
- **Zoom the whole app with ⌘= / ⌘- / ⌘0.** This replaces the per-area
  font sizes in Settings, which reset on this update.
- **Every harness uses your own model shortlist.** Star the models you
  want at the top of the picker; Shift+Tab cycles them.
- **Switch a harness off** in Settings → Accounts to hide it from the
  picker. Sessions already on it keep working.

### Fixed

- **Links in chat are underlined again**, and bare domains like
  `carbonhq.com/docs` or `localhost:3000` are links now, in your messages
  and the agent's.
- **An expanded shell row shows the whole command**, not just the
  one-line summary.
- **The browser pane stays put when the app is zoomed.**

## 0.23.4 · 2026-09-23

### Improved

- **Settings is a full-window page** instead of a dialog. Open
  transcripts stay as they were underneath.
- **Backspace unbinds a shortcut** while recording one in Settings →
  Shortcuts.
- **⌘⌥T cycles themes.**
- **Downloads and updates come from a faster mirror.** GitHub's release
  CDN was taking minutes for some people.

### Fixed

- **Picking a dark-only theme no longer forgets your light-mode choice.**
- **The Accounts tab shows the last reading while it re-reads**, rather
  than a spinner every visit.

## 0.23.3 · 2026-09-23

### New

- **The new-task page says when your agent's CLI has an update**, with
  an Update button that runs the CLI's own updater in place. pi and fx
  wait for their running sessions to finish first.
- **The `carbon` CLI updates itself alongside the app**, on the first
  launch of each new version, so agents stop hitting "run `carbon
  update`". A machine without `carbon` gets nothing installed.
- **Shortcuts can be unbound** from Settings → Shortcuts.
- **GPT-6 Sol and Luna are in the Codex picker**, with 6 Astra, 6 Sol
  and 5.6 Sol at the top.

### Improved

- **Views moved to ⌘1–⌘4 and split-view panes to ⌘⌥1–⌘⌥9.** Custom
  bindings are kept.

### Fixed

- **A CLI installed globally with pnpm 11 is found.**
- **The composer no longer draws a horizontal scrollbar** on a line
  that fills its width.
- **The Grok account row drops the raw team id.**

## 0.23.2 · 2026-09-23

### New

- **Opus 5.5 is in the model picker**, as Claude Code's Opus. Opus 5
  stays reachable under More models, fast mode included, for anyone
  who wants to stay on it.

## 0.23.1 · 2026-09-22

### New

- **A Grok Build session forks**, in a new worktree or in place, like
  every other harness. A session whose worktree has been removed is
  refused at the press rather than failing on its first send.

### Fixed

- **Settling or deleting a Grok session is instant.** It spent about
  four seconds waiting for a goodbye the agent never answers. Nothing
  is lost — its history is written as the turn goes, not on exit.
- **An issue linked by an agent shows up straight away.** The Issue tab
  waited for the next message, a reselect or a restart.
- **A session whose very first message fails no longer leaves processes
  behind**, the agent's own children included.

## 0.23.0 · 2026-09-22

### New

- **Grok Build is Carbon's fifth agent harness.** Spawn, stream, resume
  and stop, with permission cards, questions, subagents and the
  context ring. Model and effort move on a running session; a stance
  change respawns it. Fast mode is a switch rather than a second row
  in the picker, since grok ships its fast tier as its own model.
- **GitHub issues read beside Linear.** A second tracker on the same
  surfaces: the issues page, the session's Issue tab and the
  composer's `#` menu. Auth is `gh`, so there is no key to paste and
  nothing stored. An issue is named `owner/repo#12`; a bare `#12` is
  refused, a number alone meaning nothing without a repository.
  Writes are status alone — GitHub has no priority field.
- **The agent's task list is drawn in the right panel.** It used to
  vanish the moment a turn collapsed. The pane opens itself on a list
  you have not been shown and stays quiet otherwise.
- **Subagents is now More**, a catch-all tab holding the task list
  beside the runs. A section with no rows draws nothing.
- **The Browser view takes the full width**, hiding the sidebar while
  you are on it and restoring it when you leave. On by default, with
  a switch in Appearance.
- **A grok plan gets a Plan tab**, since the approval card is the only
  copy of it.

### Improved

- **The landing page is the app itself**, drawn from its own component
  classes and animated in CSS rather than captured as video.
- **Light mode's add accent is a deeper green** — it was clipped to
  the sRGB ceiling on displays that can show more.

## 0.22.4 · 2026-09-21

### Fixed

- **A long permission option no longer runs off the card.** A rule
  carrying its own subject — "Always allow mkdir -p /tmp/thing" — wraps
  instead of overflowing the crew column's right edge.

## 0.22.3 · 2026-09-21

### New

- **Chat input is a font size you can set**, in Appearance beside the
  other three. It had been stuck at the browser default; it now matches
  the transcript it feeds.

### Fixed

- **A crew child asking permission draws its card in the column**
  rather than raising a notice over a session already on screen.
- **A request arriving as a session loads is no longer lost.** It could
  leave the row lit yellow over an empty transcript, with nothing to
  answer — a permission request is never written to the log, so that
  was the only copy.

## 0.22.2 · 2026-09-20

### Fixed

- **A sidebar click on a crew row you are reading now opens it in full.**
  It changed nothing before, so it read as broken.
- **Opening a session no longer flashes.** The layout followed a read
  that had not landed yet, so the main column, crew and right pane were
  torn down and rebuilt on every cold open.
- **The follow pin survives that open too**, so a long transcript lands
  at the bottom rather than a little above it.

### Improved

- **The crew column has a left edge**, a ramp at full strength beside the
  composer and gone by the top.

## 0.22.1 · 2026-09-20

### Fixed

- **The right pane follows the crew, not each row's own memory.** It
  opened and shut row by row through a fan-out; it is one arrangement, so
  it answers under the anchor. From the sidebar or a chord the session
  answers for itself again.
- **Arriving at a long transcript lands at the bottom.** Backfill could
  drop the follow pin mid-way. A drag or a wheel up still wins at once.
- **Show more is readable on a filled bubble in light mode.**

## 0.22.0 · 2026-09-20

### New

- **The crew: a conversation's spawned sessions beside it.** A column of
  the sessions the selected one started, a strip each, so a fan-out is
  read and answered without leaving the conversation that made it.
  Clicking a strip focuses it and the one composer follows. ⌘⇧C toggles
  it; ⌘-click a row to anchor a crew of its own.
- **Accounts, in settings.** Which account each agent runs as — Claude
  Code, Codex, pi and fx — asked of the CLIs themselves, with the
  identity, the auth method and whether the login still works. Signing
  in opens a terminal and runs the command for you; Codex and pi also
  take a key straight from the form. Carbon stores no agent credential.
- **Settings groups moved to a rail.** Seven tabs across the top wrapped
  onto a second line; down the side they are one list.

### Improved

- **Placed tags are chips in the composer.** A session tag no longer puts
  36 characters of uuid in your sentence, a file mention shows its name
  and a glyph, and an issue tag shows the title rather than the
  identifier. What gets sent is unchanged.
- **Browser sits before Diff in the view tabs**, so it takes ⌘⌥2 and Diff
  ⌘⌥3.
- **A long user message is clamped to twenty lines.** A pasted stack
  trace or file no longer buries the answer it asked for. Click to open
  it; nothing is truncated.

## 0.21.0 · 2026-09-18

### New

- **Mention another session from the composer with `&`.** A fourth
  picker beside `@`, `#` and `/`. A pick writes the session's title and
  its id, so an agent handed the message has the address to `carbon send`
  to rather than a title to go looking for. Two sessions sharing a
  title trail their branch, so you can tell them apart.
- **Each project filter remembers what you had open.** A filter is a
  place you work in, so narrowing to a project no longer leaves a
  session from somewhere else selected, and applying a filter points
  the composer at that project. The arrow keys step the filter.
- **Mark a session unread from its row menu.** A session you have
  already looked at can go back to Completed.
- **Stop all in the subagent panel.** Background tasks an agent left
  running end in one press instead of one at a time.

### Improved

- **fx's provider sits on the agent row as marks.** Both controls now
  fit on one track rather than provider taking a well of its own, and
  each provider opens with a shortlist you can pick from.
- **The Files view opens with the search box focused.** The tree is one
  Escape away.

### Fixed

- **Settling or deleting a session stops everything it started.** A dev
  server or background command an agent launched kept running — and
  settling stopped nothing at all, agent included.
- **Subagent rows no longer shimmer forever.** A run whose task is gone
  now closes instead of sitting there with a Stop button for the rest
  of the session.
- **Switching to the settled list is quick again, and opens as you
  scroll.** A long history mounted every row at once and the press
  itself took a moment to register; both are gone.
- **A new Codex session keeps the model it always used.** Ranking the
  model picker had quietly moved the default for sessions created with
  no model named.

## 0.20.6 · 2026-09-17

### New

- **The PR tab says how to turn pull requests on.** Without the GitHub
  CLI the tab simply vanished, so nothing said that one install puts
  pull requests on screen. It now stays, draws the command to run with
  a copy button, and a terminal to paste it into.
- **Carbon can ask you a question in the app.** A short survey card may
  appear for installs with usage reporting on; turning reporting off in
  Settings turns it off too.

## 0.20.5 · 2026-09-17

### Fixed

- **An fx session keeps its own provider's models.** Switching provider
  in one session moved the model list under every other fx session, and
  could repair a session's model onto the provider it had just left.

## 0.20.4 · 2026-09-17

### Fixed

- **The effort control on an fx gateway model now matches what the
  model takes.** Carbon reads each model's levels from the gateway's own
  catalog, so a model with no reasoning levels — grok-4.6,
  claude-sonnet-4 — draws no effort control instead of offering four
  the model refuses.

## 0.20.3 · 2026-09-16

### Fixed

- **No more stray chime at the end of an fx turn.** Naming an fx session
  played fx's own completion sound, which landed where the first turn
  finished and read as Carbon having grown a sound per turn.
- **A session that fails to get a title now says why.** The agent's own
  reason was being thrown away as it was written.

## 0.20.2 · 2026-09-16

### Fixed

- **An fx turn ends when the answer does.** fx held every first reply
  for several seconds while it wrote the session title, leaving the
  working indicator spinning over finished work. Carbon titles those
  sessions itself now.

## 0.20.1 · 2026-09-16

### Fixed

- **The sidebar and the right panel can no longer be dragged over the
  conversation.** Each now stops where the chat's own width begins,
  whatever the window size and whatever the other pane is holding.
- **A session header no longer overlaps itself** in a narrow column.
- **The working indicator shows up when a queued prompt is handed
  over**, instead of leaving the transcript looking dead until the
  model spoke.

### Improved

- **The Changes panel says something useful when a turn changed
  nothing**, with a way through to the Diff view.

## 0.20.0 · 2026-09-16

### New

- **The sidebar and the right panel drag wider.** Both were fixed
  widths; each now holds at its default mid-drag so you can find it
  back by feel, and the separator works from the keyboard too.
- **The split view takes more than four panes.** The 2x2 cap is gone —
  the screen decides — and digits 1-9 reach panes row by row. Dropping
  a session onto an empty main column opens it.
- **⌘W closes the thing you are looking at**: the Files view's file,
  the Browser's tab, a split pane, then the panel's browser.
- **The file list hides**, leaving its filter row and the code pane.
- **fx sessions change provider mid-conversation.** It used to be
  creation-time only, and a session whose provider had moved
  underneath it could not be opened at all.

### Improved

- **A large file opens instantly in the Files view.** An 8000-line
  lockfile switched tabs in ~56ms where it took up to 900ms.
- **The PR panel costs a fraction of your GitHub rate limit.** Reading
  a branch used to spend 11 API points per poll, which two Carbon windows
  could drain in an hour and leave every agent's own `gh` call failing.
  It is 2 now.

### Fixed

- **fx keeps its working indicator up for the whole turn**, instead of
  going dark while the model wrote its first message or worked behind a
  finished one.
- A newly opened file tab scrolls into view rather than sitting off the
  end of the strip.

## 0.19.0 · 2026-09-16

### New

- **A Files tab beside Chat, Changes and Browser.** A folder tree with a
  filter box, an editor's tab strip, and the same code renderer the diffs
  use. A file link in the transcript opens here rather than leaving for an
  external editor; ⌘-click still goes out there.
- **fx takes your whole held queue as one turn.** A second sentence typed
  while fx is working no longer waits out the answer to the first, and
  **Now** (⌘⏎) under the newest bubble stops the wait and sends
  immediately.

### Improved

- **Code colours ~6x faster.** A 2000-line diff took 5.8s to highlight and
  now takes 0.9s.

### Fixed

- **A prompt sent to a resumed session shows up straight away**, instead of
  sitting off screen for the seconds the agent takes to wake up.
- ⌘⏎ no longer sends the draft by accident.

## 0.18.5 · 2026-09-16

### Fixed

- **A screenshot no longer disturbs the page you are looking at.** An agent
  sizing one used to leave the browser pane letterboxed for the rest of the
  session, and taking one visibly reflowed the page on screen. The size an
  agent asks for is capture-only now, and the view hides behind a still of
  the page for the shot.

## 0.18.4 · 2026-09-15

### New

- **fx is told Carbon's rules**, which it had no way to learn before —
  `fx acp` has no system-prompt surface at all, so they ride the first
  prompt of a new session and the transcript still shows what you
  wrote.
- **fx's remaining tool calls are drawn as work** rather than as wire
  names: a fetched page reports what it fetched, a search names its
  pattern instead of the directory it scoped, and a run of subagents
  lists its tasks rather than collapsing into a count.

### Fixed

- **The browser pane stays on screen under menus and dialogs.** Any
  dropdown anywhere left it a hole; now it only hides where something
  actually lands on it, behind a picture of the page.
- **An error stays in the session it came from.** One session's
  failure used to follow you into every other session and the new-task
  composer.
- **A new fx chat keeps a model that matches its provider**, rather
  than sitting at "Select Model" after a provider switch.
- **fx is drawn last in the agent list**, and ⌘⇧A steps the same
  order.

## 0.18.3 · 2026-09-15

### Fixed

- **fx sessions get the MCP servers from `~/.fx/mcp.json`.** `fx acp`
  reads no config of its own, so a Carbon fx session ran without the
  tools the same machine's `fx` shell had. Sent on resume too. A
  server Carbon cannot authenticate is dropped rather than taking the
  whole session with it, and tokens named by `bearer_token_env` are
  read through the login shell, so a launch from the Dock resolves
  them like a terminal does.
- **⌘⌥↑/↓ steps projects**, which is what it always said it did — it
  only moved by project where a split group existed, and otherwise
  repeated ⌘⇧↑/↓.

## 0.18.2 · 2026-09-15

### New

- **Fast mode**, a row in the model picker, on Claude Code, Codex and
  fx. Each vendor charges for it differently, so the row carries their
  own sentence about what it costs. Claude Code and Codex can be moved
  in place; fx settles at creation. pi has none.
- **`carbon new --fast`** starts a spawned session on that tier. A
  session inherits its parent's setting only within the same agent.
- **Claude Code says when it refuses fast mode**, and that sentence is
  drawn under the row rather than the switch sitting lit while the
  turn runs at ordinary speed.

### Fixed

- **An fx session resumed after a provider switch keeps its own
  provider**, rather than coming back on whatever fx points at now and
  failing the turn with nothing on screen saying why.
- **An fx model that refuses the effort it was left on now opens.**
  The level is dropped, the prompt still sends, and the transcript
  names the levels that model does take.
- **fx's fast tiers are read off the gateway's own list**, so the
  toggle is offered where it works and the duplicate `-fast` rows stay
  out of the picker.
- **Switching fx provider leaves `~/.fx/settings.json` at the
  permissions it found**, where it used to hand the file back
  world-readable on every switch.

## 0.18.1 · 2026-09-14

### New

- **fx sessions get a `/` picker**, filled from the skills fx itself
  would run — its own roots on disk, since fx publishes no command
  list. A skill linked in from outside the workspace or home is left
  out, matching what fx will actually load.

### Improved

- **A harness with no slash commands says so in one line** instead of
  opening an empty menu, and only once its own list has answered — a
  CLI that could not be reached is not a CLI with nothing to offer.

## 0.18.0 · 2026-09-14

### New

- **fx is a fourth harness.** Pick it in the composer like Claude Code,
  Codex or pi: sessions stream, resume and stop, permission requests
  are answered in the transcript, and model, effort and stance apply to
  a running session in place. Models come from fx itself, so one it
  ships is pickable without a Carbon release. fx has two stances of its
  own, Ask and Auto, so the picker offers those: a session arriving on
  Plan asks about everything, and one arriving on Bypass runs as Auto.

## 0.17.3 · 2026-09-14

### Improved

- **A failed turn draws one muted line, not a paragraph in red.** A
  refusal's own reasoning is truncated to its first line, and it leads
  with "Permission denied." where that verdict would otherwise sit past
  the cut.
- **The `#` issue picker opens from the same cache the Issues page
  fills.** Opening it and typing in it no longer costs a Linear round
  trip each, and cached rows are filtered locally while the network
  answers.

### Fixed

- **A session whose login expired now recovers on the next prompt.**
  The CLI remembers being logged out for the life of its process, so
  logging in next door changed nothing and restarting the app was the
  only cure. Carbon restarts the child itself, even where a background
  task is still running.
- **Sessions whose worktree was removed outside Carbon are repaired at
  launch**, so the PR panel stops reporting that it could not run `gh`.
  A session is never moved into a checkout another session is working
  in.
- **Browser screenshots are laid out at a real viewport** — 1440×900,
  or whatever `set viewport` / `set device` last asked for — rather
  than at the pane's own width, which returned desktop pages at phone
  breakpoints.
- **A subagent run with nothing to open no longer sits indented** under
  one that has something.

## 0.17.2 · 2026-09-13

### New

- **Codex's model list comes from Codex.** A model OpenAI ships is
  pickable the day it lands rather than the day Carbon next releases. The
  first two rows are the top level and the Shift+Tab cycle, so a new
  flagship arrives there on its own; the rest fold into More models. The
  built-in table stays as the offline fallback.

### Improved

- **A prompt running one of Greptile's commands is tinted to say whose
  it is**, queued or sent.
- **Analytics counts a day you used Carbon**, not only a launch or a new
  session — a day spent in one resumed session read as nobody there.
  Still nothing about what you write.

### Fixed

- **Links in your own messages no longer draw a dark underline** under
  white text in default light.
- **A subagent run with nothing to show can't be expanded** onto an
  empty box. It opens again as soon as it has events.

## 0.17.1 · 2026-09-12

### Improved

- **Analytics moved to PostHog, and the settings row now says what is
  measured.** Three events — a launch, a session starting, a feature
  being used — and nothing about what you write. Opting out clears the
  install id, so opting back in reads as a new person. Crashes and
  wire-format failures report where they happened — a file and line, a
  harness and stage — and never the message beside it, since those carry
  prompts, code and paths.

### Fixed

- **Opting out can no longer be undone by an unrelated setting.** A
  transcription pick or a Linear account written back from a stale read
  restored analytics to on.
- **Installing an update waits on the turn, not on background tasks.** A
  session running a dev server used to block the button for good.
- **A subagent row stops shimmering once its run goes to background.**
- **Sidebar dates stay on one line.**

## 0.17.0 · 2026-09-11

### New

- **Font size and shortcut rebinding in Settings.** Interface, chat and
  code each take their own size, applied before the first paint like the
  theme. Every shortcut in the app can be recorded onto another chord;
  a chord another action or the system already holds is refused and the
  row names the holder. Keycaps everywhere draw what the key actually
  fires.

### Improved

- **A fresh install opens in light mode.** A pick you have already made
  is untouched.
- **Unfocused panes dim while you type.** One composer under four
  transcripts can send into the wrong session, so the panes step back
  the moment typing takes the placeholder's name away.

### Fixed

- **The right pane remembers itself per session.** One app-wide flag left
  it opened on a session's PR and blank beside the next, which had none.
  The tab pick follows the session; in a split, the pane's open state
  follows the group.
- **The Subagents tab is hidden where a session has none**, the same rule
  the PR, Docs and Issue tabs follow.
- **PR comment previews read as text.** A bot writes HTML as often as
  markdown, so a collapsed row drew raw `<h2><a href="...">` tags.

## 0.16.2 · 2026-09-10

### Fixed

- **⌘1–4 run clockwise round the split.** They followed the order panes
  were added, so in a 2×2 ⌘2 landed under ⌘1 rather than beside it. Now
  top row left to right, then bottom row right to left.

## 0.16.1 · 2026-09-10

### Improved

- **Each theme sets its own glass.** How much desktop shows through the
  window was one number for every palette, so it was tuned for none of
  them. Every shipping theme now names its own, light and dark apart.

## 0.16.0 · 2026-09-10

### New

- **Up to four sessions side by side.** Drag a sidebar row onto the
  transcript to open it beside, above or below the one you are on, or to
  drop it on top to replace it. The panes make a group, which lives under
  the space you made it in and draws as its own run at the top of the
  sidebar; it dissolves when one session is left. One composer serves the
  focused pane and names it in the placeholder. ⌘1–4 focus a pane, ⌘⌥W
  closes one, ⌘⌥↑/↓ step groups as a single row. **The view tabs moved to
  ⌘⌥1–3.**

### Fixed

- **Stop no longer kills your dev server.** It interrupted the turn and
  then stopped every background task with it — Monitors, subagents and any
  server you had asked to keep running. Backgrounding a task is a request
  for it to outlive the turn, so Stop now ends the turn and leaves them be.
  The subagent panel still stops one on its own.
- **Code takes its colours from the app's palette.** Every diff and fence
  drew Pierre's theme whatever you had picked, since the default only ever
  resolved the light or dark half. Catppuccin, Gruvbox and One Dark Pro now
  reach the themes they were ported from.
- **Switching to a session with browser tabs no longer opens the right
  pane.** Only an agent opening the first tab does that, which is what it
  was for.

## 0.15.0 · 2026-09-09

### New

- **An issue's status and priority change from Carbon.** Menus on the opened
  issue's header and on the Issues page's rows — the first thing Carbon
  writes back to a tracker. The glyph moves as you click and the write
  reconciles behind it; a refused write puts the old value back and shows
  what Linear said. ⌘⇧F focuses the Issues search, ⌘-click opens a row in
  Linear.
- **Markdown in your own messages renders.** `**bold**`, `` `code` `` and
  `[links](https://example.com)` draw as themselves in the prompt bubble
  instead of showing their delimiters. Inline marks only — a prompt is a
  sentence, not a document, so headings and bullets stay the characters you
  typed.
- **Paths in a message are clickable and open at their line.** `src/a.ts:12`
  in your own message or the agent's opens the file there. Relative paths
  resolve against the session's directory.
- **Shift+Enter continues a markdown list.** A new `- ` or the next number,
  with the items below renumbered; on an empty item it takes the marker off
  instead.

### Fixed

- **A message relayed with `carbon send` no longer arrives as one paragraph.**
  A literal `\n` written into a shell string now draws as a line break.
- **Opening a menu no longer killed every keyboard shortcut for the rest of
  the session.**

## 0.14.0 · 2026-09-05

### New

- **Carbon has a browser.** ⌘3 for the full view, or the Browser tab in the
  right pane. Tabs with favicons, device sizes, zoom, hard reload and
  DevTools on their chords, and a list of local servers that shows only
  this checkout's — another worktree's dev server never appears. Each
  session gets its own tabs and its own cookies.
- **Chromium is not in the download.** The app fetches it a few seconds
  after the first window opens, ~330MB, and Settings → Integrations shows
  where it has got to. Keeping it out of the bundle keeps it out of every
  update too.
- **`carbon browser` lets an agent drive that browser** — open pages, click,
  type, read and screenshot, in its own session's tabs and nowhere else.
  **It needs a matching CLI: run `carbon update`.** An older `carbon` is
  refused by this app outright, and that refusal covers every command, not
  just the browser ones.
- **A link in the chat asks where to open.** Carbon's browser or the system
  one, with ⌘-click skipping the question. URLs you type in your own
  messages are clickable now too.
- **⌘F searches the sidebar.** It works with the sidebar collapsed, and Esc
  clears the field while you are typing in it. Settling a session clears
  the query too — you found the row you came for, and the list it lands in
  is filtered by that same query.

### Improved

- **Transcripts you have stopped looking at leave memory.** Every one opened
  since launch used to stay resident, around 650MB after a day. A transcript
  is dropped on archive, on settle, and after ten minutes unviewed — never
  the one on screen, never one mid-turn, never one holding a card. Pictures
  in a transcript load as you reach them rather than all at once.
- **The main column's Changes tab is now called Diff**, which is what it
  shows. The right panel keeps its own Changes tab — that one answers what
  this turn did, where the view answers what the repository looks like.
- **A large amount of unused code is gone** — dead components, duplicated
  helpers, a marketing page's worth of unshipped sections. None of it was
  meant to change what the app does.

### Fixed

- **A notice on its way out no longer swallows the next one's shortcut.** A
  card that says "Deleted" sits for a moment before it goes, and it stayed
  what ⌘G and ⌘⇧D acted on for that whole moment — so one press did nothing
  and the other dismissed a card already leaving. One press is now one card.

## 0.13.2 · 2026-09-04

### Fixed

- **Installing an update relaunches the app again.** Install swapped the
  bundle and then quit for good — the relaunch ran on a path this app's own
  exit handler got to first. It now launches the new bundle before the old
  one exits, and a refusal is reported instead of leaving nothing running.
- **A sidebar row's working orb no longer overlaps its title.** The slot
  took its width from the hover buttons, which a pinned row mid-turn draws
  none of.

## 0.13.1 · 2026-09-03

### Improved

- **The space switcher takes the project filter's shape** — a name over a
  dot track, click to step to the next — so the two controls that scope the
  session list work the same way. Their order is yours to set, with ▲▼ in
  Settings.

### Fixed

- **Memory: the working orb and the shimmer get their own compositing
  layers.** Both repaint every frame, and painted into the page they
  repainted the whole document at animation rate whenever a session was
  mid-turn — which fed a WebKit leak of around a gigabyte an hour of use.

## 0.13.0 · 2026-09-03

### New

- **Spaces scope the sidebar to a set of projects.** A space is a tag on a
  project, so joining one needs nothing set up. Switching narrows the
  sidebar, the project picker, the session chords and both notification
  channels; the dock badge still counts everything, since it names no
  session.
- **The docs panel watches the files it has open.** A doc edited elsewhere
  is picked up rather than sitting stale until Refresh — a clean one adopts
  the new text, a doc you were editing keeps every keystroke and asks at the
  save whether to discard, overwrite, or back out with the text intact.
  ⌘⇧← and ⌘⇧→ step between docs.
- **Codex gets a slash picker, filled from its skills.** Codex expands no
  slash command, so a picked skill travels as its own input item instead of
  as prompt text. A lookup that cannot be made fails the send rather than
  going out as literal text.

### Improved

- **A question card's free-text answer is a box that grows.** A typed answer
  runs to a sentence, where the old single-line input scrolled it sideways
  out of view. Shift+Enter adds a newline.
- **Settle is hidden while a turn is running**, since the write lands but
  the agent keeps working.

### Fixed

- **Memory: transcripts you are no longer looking at are let go.** Every
  transcript opened since launch stayed resident — around 650MB after a day.
  They are now dropped on archive, on settle, and after ten minutes
  unviewed, never the one on screen, one mid-turn, or one holding a card.

## 0.12.8 · 2026-09-02

### Improved

- **Dictation loads its model on the press, and lets it go.** The engine was
  warmed at launch and held for the session — most of a gigabyte resident
  whether or not you ever dictated. It now loads when you start recording
  and unloads after ten idle minutes.
- **Settled sessions no longer split out Pinned.** A pin keeps a session in
  reach while the work is live; a history has no use for the group, so it
  and the Pin action are gone from the settled view.

## 0.12.7 · 2026-09-02

### Improved

- **Light mode is tinted, and it is Default's own palette now.** Light was
  the derived ramp at no hue; it runs cool blue throughout — tinted greys,
  a blue primary, and veils mixed off the foreground so they take the hue
  without naming a colour.

## 0.12.6 · 2026-09-02

### New

- **Check for Updates from About.** The menu bar's check reported into the
  sidebar, so a collapsed sidebar left the answer nowhere to land. The
  About tab carries the same check and every state of it.

### Fixed

- **pi's edits draw a diff again.** pi spells a replaced region
  `oldText`/`newText`, where the diff reader only knew
  `old_string`/`new_string` — so every pi edit printed raw JSON instead of
  the change it made.

## 0.12.5 · 2026-09-02

### New

- **A More models submenu, and Ultra on Codex.** The model menu keeps the
  models worth a chord at its top level and folds the rest under "More
  models"; Shift+Tab cycles exactly what the top level draws. Claude Code
  cycles Fable 5.1 and Opus 5, with Fable 5, Sonnet and Haiku below —
  where a pinned previous generation is the only route to a model no CLI
  lists. Effort gains Ultra above Max, offered per model, since that is
  how Codex reports it.
- **The sidebar leads with what is waiting on you.** Each project splits
  into needs-attention, then completed, then the rest, so a session
  blocked on a question no longer sits wherever recency put it. A nest
  takes the strongest state anything in it holds, and a project under
  three rows is left whole.
- **Start a task from a project heading.** Hovering a heading reveals a
  plus; clicking it opens the empty composer with that project picked.
  ⌘⇧P steps the project picker where it is drawn.

### Fixed

- **Agent CLIs installed through a version manager are found.** A bundled
  app inherits launchd's PATH, so only the known-directories list can find
  a CLI, and it knew nvm alone — a mise- or asdf-managed install went
  undetected. Every child also gets a `node` it can actually run, which is
  what an npm-installed CLI needs to start at all.
- **A new session's first prompt draws straight away.** It used to wait on
  the worktree, the spawn and the harness ack — one to two seconds on
  Codex and pi — while every later prompt appeared at once.
- **The spinner stops wobbling over glass.** Unpromoted, the rotating box
  was snapped to whole device pixels every frame, so a small arc orbited
  by a subpixel wherever it sat over the window's vibrancy.
- **Switching agent no longer flickers the model menu.** One list carried
  the previous harness's answer until the next landed, drawing one agent's
  models under the other's name.

## 0.12.4 · 2026-09-01

### Fixed

- **Quitting no longer crashes.** Once a transcription model had been
  loaded, quitting raised a crash report every time: the Metal backend
  frees its residency sets on the way out, after the Metal runtime is
  already down. 0.12.3 made this everyone's problem by loading a model
  at launch rather than on the first press.

## 0.12.3 · 2026-09-01

### New

- **A failed dictation keeps the audio.** The samples used to go into
  the engine and vanish with it, so the only cure was saying the whole
  thing again. Every recording is now parked on disk until the model
  answers, and Retry sends the same audio back through — including when
  the failure was a model that wasn't installed yet.
- **Other audio is muted while you dictate.** The microphone hears the
  speakers, so anything playing landed in the transcript as words nobody
  said. Your prior state is restored, so a machine already muted stays
  that way.

### Improved

- **The model loads before you press the mic**, at launch and whenever
  the selected model changes. Loading takes seconds and a first
  dictation is usually one word, so it could not hide behind the
  recording. Costs a resident model for a reader who never dictates.
- **Deleting a worktree from a notice is ⌘⇧D**, since plain ⌘D is
  dictation app-wide and a card raising itself mid-sentence must not
  take a chord the composer owns.
- **The composer takes focus when dictated words land**, and only if
  you are still on the session you spoke into.

## 0.12.2 · 2026-09-01

### New

- **Start work on an issue from the issues page.** The button hands you the
  empty composer with the issue already tagged, rather than starting a session
  behind your back — the page spans the whole workspace, so the project, agent
  and model are still yours to pick.

### Fixed

- **Dictation can reach the microphone.** 0.12.1 shipped it unable to: the
  bundle is signed with the hardened runtime, under which macOS refuses the
  mic before ever prompting unless the audio-input entitlement is granted. No
  dialog appeared and no row showed up in Privacy & Security.
- **The context ring fills for pi sessions**, and stays empty rather than
  showing a figure that would mislead — after a compaction, or on a turn that
  failed or was stopped.
- **The issues page waits for its first read.** Only the settled headings can
  draw without an answer, so for a beat they were the whole page and it read
  as a workspace with nothing left to do.

## 0.12.1 · 2026-09-01

### New

- **Dictate a prompt, transcribed on this machine.** ⌘D, or the mic beside
  send. No audio leaves your computer.

  **No model ships with the app** — Settings gains a Transcription tab that
  downloads one, and pressing the mic with none opens it. Each model lists its
  languages, size, and speed and accuracy scores.

  The words land in the draft of the session you spoke into, so switching away
  mid-recording doesn't lose them or file them somewhere else. Stop and cancel
  are separate controls; Escape cancels.

### Fixed

- **A resumed session no longer sorts its whole history above the reply.** A
  subagent numbers its own events from zero in the same log, so reading the
  last line restarted the count — and every event after it drew above
  everything that came before, which read as the answer never arriving.
  Already-affected logs heal on the next read.
- **⌘⇧A reaches pi.** The chord toggled between two agents, written when there
  were two, so the third was unreachable from the keyboard. It now steps the
  picker's own order.
- **A new session keeps the model you picked for that agent.** Starting one
  after visiting another agent's session repaired your pick against the wrong
  agent's list and landed on whatever led it.
- **The send button turns into Stop rather than swapping**, and spinners no
  longer wobble on the pull request buttons.

### Upgrading

- **macOS 11 is now the minimum.** The transcription engine needs it, and the
  version claimed before was a default nothing had tested.

## 0.11.0 · 2026-09-01

### New

- **pi runs, as a third agent.** Pick it in the composer beside Claude Code and
  Codex. Sessions stream, resume and stop; reasoning, answers, tool calls and
  token counts all reach the transcript.

  **A pi session runs ungated, and that is pi's own shape, not a setting.** pi
  has no permission system — not a different one, none — so there is nothing
  for Carbon to ask through and the stance picker is hidden there. Everything the
  agent runs, it runs. The gate is an extension Carbon will ship; until then, know
  what you are starting.

  pi names no default model on purpose, since which models work depends on the
  providers you have logged into. With none picked, pi's own settings decide.

- **A model library, for agents with more models than a menu can hold.** pi's
  list is whatever every provider you're logged into serves, so the picker draws
  your starred models grouped by provider and a searchable dialog holds the
  rest. A session's own model always draws, starred or not. Claude Code and
  Codex keep their whole list — each ships a handful, where a shortlist would be
  one more thing to set up.

### Fixed

- **Stopping a pi session asks it to leave rather than killing it.** pi holds a
  lock while it runs and a clean exit releases it, where a kill leaves the next
  pi waiting the stale one out for ~30 seconds — which looked exactly like Carbon
  hanging, in a different session.
- **A pi that dies mid-turn closes its own turn**, rather than leaving the
  session working with a finished transcript and a Stop that did nothing.

## 0.10.1 · 2026-09-01

### New

- **Two more themes: One Dark Pro and Cobalt2.** Both dark-only. The default
  palette is called Carbon now — the same colours under a name of its own, and
  the theme you had set stays set.
- **Copy a table from the chat.** Wide markdown tables scroll in place instead
  of being squeezed to a letter a line, and hovering one reveals a copy
  control.

### Fixed

- **A queued prompt draws its attachments.** An image attached to a prompt sent
  mid-turn looked dropped until the turn ended. Cancelling a queued prompt now
  hands the files back to the tray with the text.
- **A new worktree can't take a name a landed branch still holds.** The
  `worktree-<name>` branch stays on the remote after a session settles, and the
  PR tab looks sessions up by branch — so a redrawn name opened onto an
  unrelated merged pull request. The pool of names is much larger now, since
  every landed PR retires one for good.
- **Deleting a worktree no longer holds the dialog open** behind a spinner. The
  press starts the work and the surface answers at once; a refusal that lands
  afterwards takes it back and carries git's own reason.
- **A project heading no longer drifts a tooltip over the sidebar** while
  you're scanning it.
- **Fullscreen drops the glass for every theme**, not just the default. There
  is nothing behind a fullscreen window, so the layering cost contrast and
  bought no depth.

## 0.10.0 · 2026-08-31

### New

- **Markdown opens in the side panel, and you can edit it there.** Clicking a
  `.md` file in the chat used to hand it to an external editor to read
  something Carbon already renders. It now opens in a Docs tab beside Changes
  and PR, with a view/edit toggle. Anything that isn't markdown still goes to
  your editor.

  Saving is explicit, and a save is refused rather than landing if the file
  changed underneath — the agent shares the checkout — with Reload or
  Overwrite offered at that point.

- **A Branch tab in the Changes view, for this session's own commits.**
  History logs the whole branch, so a session's commits sat buried under
  however long the branch it forked from is. The base comes from the branch's
  own reflog, so a session started from another session's branch doesn't claim
  that branch's work.

- **Beta updates, in Settings under About.** The channel existed and nothing
  could reach it. Turning it on offers prereleases; turning it off leaves you
  on the next stable build, since a stable release always sorts above the
  betas that preceded it.

### Fixed

- **A light palette on a Mac set to Dark no longer goes grey.** The window's
  blur followed the system rather than the mode you picked, and light hid it
  by nearly giving up on glass. It's properly translucent again.
- **The composer has an edge again in dark mode.** It was left with neither
  border nor shadow, so the card floated over the transcript with nothing
  drawing the box.
- **A stable release no longer moves the beta channel backwards.** A hotfix
  shipped while a beta was open replaced the beta manifest with an older
  version, so beta readers saw nothing and a fresh opt-in could never reach
  the open beta.

## 0.9.3 · 2026-08-31

### Fixed

- **Merging a pull request no longer announces every other one as ready.**
  GitHub recomputes mergeability across the project on a merge, and each PR
  settling back out of that window raised its own "Ready to merge" card.
- **An unrecognised agent name no longer empties the sidebar.** One session
  written by a build that knows an agent this one doesn't failed the whole
  index, so every other session vanished with it. The name is now carried
  through untouched.
- **Unsettling a session follows it out of the settled view.** The row left
  the list it was drawn from and the view stayed put, so the reader was left
  looking at where it had been.
- **The agent names files by absolute path**, so a filename in its prose is a
  link you can click. Codex also learns what "parent session" means — it read
  it as a git parent and went looking through commits.

## 0.9.2 · 2026-08-30

### New

- **Light mode works for the Default theme.** It was the last theme with no
  light side, so the mode picker sat disabled for anyone who never changed
  palette. System, Light and Dark all apply now.
- **A logged-out agent offers a way back in.** An expired login ended every
  turn with the harness's own sentence and nothing to do about it — `/login`
  cannot be reached from inside a session. The composer now names the cure and
  a button opens the login in a terminal. A wording neither harness recognises
  still reports the failure as before.

### Improved

- **Model takes Shift+Tab**, the cheapest chord, since it is the pick reached
  for most often; effort moves to ⌘⇧E and double-tap Shift is gone. ⌘I opens
  the issues page.

### Fixed

- **A failed turn draws its sentence once.** The harness sends it twice, so
  every failure appeared in white and again in red.
- **Opening a long session is fast again.** A 61-turn session took ~700ms
  before anything appeared; the newest turns now draw first and the rest fill
  in above them.
- **`carbon` tells a sandboxed refusal from a closed app.** Every connect error
  read as "Carbon isn't running", which named no cure when the real cause was
  the agent's own sandbox. Update the CLI with `carbon update`.

## 0.9.1 · 2026-08-29

### New

- **Codex knows Carbon's rules.** Claude Code was given them at spawn and Codex
  was given nothing, so it knew neither the reply style nor that `carbon`
  exists. It has its own instructions now, sent on resume too, and
  `carbon skill install` writes the skill where Codex reads it. Update the CLI
  with `carbon update`.

### Fixed

- **A Codex session gets a generated title.** Titling always shelled out to
  `claude`, so a reader without it installed silently kept every session's
  prompt-derived title. Codex titles itself now.
- **The model picker remembers a model per agent.** One stored pick served
  both, so switching agent and back replaced a deliberate choice with whatever
  led the list. A new Claude Code session also seeds Opus rather than Haiku —
  seeding cheap made every untouched session weak.
- **A spawned session no longer inherits an effort its agent didn't ask for.**
  The two ladders share every name and Codex accepts whichever is passed, so a
  Claude parent on High started its Codex child above Codex's own default,
  silently.
- **The composer's picker is readable over the transcript.** It was the last
  floating list with no blur behind it, so the transcript showed through the
  list of files or commands.

## 0.9.0 · 2026-08-29

### New

- **Codex runs, as a second agent.** Pick it in the composer beside Claude
  Code and the session spawns `codex app-server` instead. Sessions stream,
  resume and stop; the transcript draws messages, reasoning, shell calls and
  file diffs; the context ring fills. Approvals are wired, and the buttons on
  the card are Codex's own — where it offers no way to refuse, Carbon adds one.

  Two differences are Codex's, not choices: it splits Carbon's permission mode
  into two settings (when it asks, and what a command may touch), and it has
  no plan mode, so Plan is hidden there. Changing model, effort or mode
  restarts the session, image prompts are not supported yet, and a Codex
  session cannot be forked.

- **The agent's CLI is checked before you type.** Picking an agent that isn't
  installed marks it in the picker and draws a notice with the vendor's own
  install command and a link, rather than failing after a session already
  exists.

- **Click a filename in the chat to open it in your editor.** It revealed the
  file in Finder before. Tool rows, `@mentions` in your own messages and a
  path an agent writes into a sentence all reach it, and the editor is its own
  preference — Finder stays the default, and any failure falls back to it.

- **Open a session's working directory in an editor, terminal or Finder.** A
  split button in the right panel's tab row: the left half opens in whichever
  app you chose last, the chevron picks without launching anything. Installed
  apps are detected with their own icons.

### Improved

- **Settings has tabs.** Five groups in one scroll meant reading past four
  to change one.
- **Accept edits is gone as a permission mode.** It applied file edits without
  asking while still asking about commands — too narrow a promise to sit
  beside Auto. Sessions set to it now read as Auto.

### Fixed

- **A session running a dev server can be forked again.** Fork refused while
  any background task was outstanding — and a dev server never ends — so it
  was refused for the rest of that session's life, with the menu item left
  enabled. It now refuses only while a turn is actually in flight.
- **`carbon issue link` works inside a worktree session.** The documented form
  named `$CARBON_SESSION_ID`, and the agent's own guard refuses any command
  naming an environment variable there — silently, so the issue was never
  linked. The session id is now optional and read by the CLI itself. Update
  the CLI with `carbon update`.
- **"Spin up a session" starts a Carbon session.** That phrasing and its
  neighbours reached for the agent's own subagent tool instead.

## 0.8.2 · 2026-08-28

### New

- **A Skill call reads as one.** The harness types it like any other tool and
  leaves the title empty, so the row said "Skill" over raw JSON and a result
  that only repeated the name. It now carries the skill's name in the header
  and its brief as prose, and the name shows as soon as it lands.
- **A retrying turn says so.** The API retries up to ten times behind a turn
  that otherwise just looked slow. The attempt count leads, and the cause is
  named where the wire carries one.

### Improved

- **Run server moved into the handoff row**, behind the composer, where the
  other canned prompts live — the toolbar sets things, and this one acts.
  The row is three buttons now: Commit, Create PR and Run server. Five ran
  wider than the composer and drew over the right panel. Commit & push,
  Draft PR and Push are a sentence in the composer like every other button
  there already is.

### Fixed

- **A `#DRA-53` you typed no longer links the session to that issue.** Every
  tag in a prompt was written onto the session, so "this is unrelated to
  #DRA-53" filed the session under it forever. The tag still draws as a
  button; linking is the agent's to do.
- **A question the CLI withdraws no longer leaves its card standing.** The
  card sat there answering nothing and the waiting mark stayed lit until the
  session ended.
- **A failed turn shows what went wrong.** It printed "Turn failed —
  stop_sequence" over the harness's own sentence, which is the half worth
  reading — "resets 9:05pm", "run /login".
- **The branch button in the session header says what it copies.**

## 0.8.1 · 2026-08-28

### New

- **Run server, in the composer toolbar.** Starting a session's dev server
  meant finding its worktree path and pasting it into a terminal, once per
  session. The button sends the prompt instead, so the server lands as a
  background task the orb already shows and the subagent panel already stops.
- **Click the branch in the session header to copy its directory.** That path
  is what gets pasted into a terminal, and a worktree session's directory is
  not the repository root the title names.

### Fixed

- **A background task no longer holds the turn open.** A dev server, a
  `Bash(run_in_background)` or a `Monitor` never ends on its own, so the
  session sat working — Stop armed, the indicator spinning, no completion
  notice — until you clicked Stop yourself. The turn now ends with the
  agent's own reply, and a background subagent reporting back later opens
  its own turn, which is what the hold was there for.
- **A tool call caught by a child exiting no longer shimmers forever.** The
  CLI cannot announce its own death, so the last task set stood until
  something else replaced it.
- **Badge images in a pull request comment sit on their line.** A severity
  badge inside a heading dropped the title to the badge's bottom edge and
  padded the line out. A paragraph holding nothing but an image keeps its
  own spacing.

## 0.8.0 · 2026-08-27

### New

- **Linear issues, read-only.** An Issues page in the main column with scope
  chips, search and groups by state; an Issue tab in the right panel carrying
  the description, uploads, people and comments; and `#DRA-53` tags in the
  composer that resolve on send and open the issue from the sent message.
  Connect with a personal API key on the page itself — Carbon never writes to
  the tracker, so nothing moves status or leaves a comment. Your agent still
  wants Linear's own MCP server to read an issue in full.
- **Themes, and light mode.** Default (the old greys), plus Catppuccin and
  Gruvbox as real ports. Light mode ships for both; Default stays dark-only
  and the mode control says so. Set them in Settings, under Appearance.
- **Search the sidebar.** The Search button becomes a field in place and
  typing narrows the list by title. Pins, project headings and nesting all
  hold while a query is on.
- **A Pinned group leads the sidebar.** Pinning worked end to end and drew
  nothing; a pinned session now leads the list whatever project it is in, and
  its children follow it there.
- **Delete branch on a merged or closed pull request.** Merging left the head
  branch on the remote forever. The row is remote-only and refuses a fork's
  branch outright.
- **`carbon update` stops when it is already current.** It used to download and
  swap the binary every time and say nothing about being up to date. `--force`
  still reinstalls.

### Fixed

- **A new task no longer opens with the wrong pane.** The right pane is
  app-wide, so a new task inherited whichever one the last session left open
  and drew an error the moment the first prompt created the session.
- **`[blocked]` no longer lands in prose.** Link hardening dropped an
  unresolvable href and then wrote the word beside it, so review badges and
  bare relative paths in agent output both put it into the text you read.
- **The dev build names its checkout.** Several worktrees mean several dev
  builds that look alike, so the badge reads `Dev · <branch>` and sits at the
  bottom of the sidebar.
- **A busy dev port no longer fails the build.** One worktree's `pnpm tauri
  dev` refusing to start because another's is already running was the ordinary
  case with several sessions open; the port is now probed upward from 1420.

## 0.7.3 · 2026-08-26

### Fixed

- **The sidebar mark and the PR panel no longer disagree.** They read GitHub
  separately — one per repo, one per branch — with nothing joining them, so a
  "Ready to merge" notice could land on a panel still saying checks were not
  passing, or the panel went green beside a row still spinning. Each read now
  tells the other when something changed, and a panel-triggered read stays
  quiet so the two cannot keep asking `gh` on each other's behalf.
- **A stale answer can no longer overwrite a newer one.** Reads are sequenced
  per branch, so a slow reply landing last stops winning, and two pull requests
  on one branch are now picked the same way in both places.

## 0.7.2 · 2026-08-26

### New

- **A settings dialog, and analytics behind a switch in it.** Carbon now reports
  one event — `app_started`, carrying no properties — so there is a count of
  how many people run it. Nothing about your sessions, prompts, repositories or
  files is collected, and there is no second event.

  **It is on by default.** Turn it off in Settings, or set `CARBON_NO_ANALYTICS`
  in the environment, which wins over the stored setting in one direction: it
  can switch reporting off, never on.

### Fixed

- **A dev build no longer steals the installed app's socket.** They share one
  file, so running `pnpm tauri dev` took the channel over — every `carbon` call
  reached the dev app while the installed app's own agents wrote into a socket
  nobody was listening on. Each build now has its own.
- **Project groups follow the project list's order**, not the recency of the
  sessions inside them. Replying to any session used to lift its whole project
  above the others, moving a heading under your eye mid-turn.
- **A relayed message no longer shows its plumbing.** The
  `[message from the Carbon session …]` prefix is what tells the receiving agent
  who sent it, but it was drawn in the bubble too — the avatar above already
  says that.

## 0.7.1 · 2026-08-26

### Improved

- **The sidebar groups sessions by project.** All Projects used to interleave
  rows from every repo with nothing saying which one a row belonged to. Rows
  now gather under a muted project name, taken from the sessions actually
  present — so an idle project draws no heading at all. A spawned session stays
  under its parent whatever its own project says, and ⌘⇧↑/↓ still walks the
  order you see.

## 0.7.0 · 2026-08-26

### Upgrading

**Update the app first, then the CLI.** This release moves the app/CLI socket
to protocol v2, and the two refuse each other across that line rather than
guessing — an old CLI silently ignoring a field it does not know is how a
session spawned to review unpushed work reviews none of it and reports back
that everything looks fine. The app is the half that cannot be fixed from an
agent, so it goes first; the CLI then self-heals with `carbon update`.

**If you are on CLI 0.1.0, re-run the install command by hand:**

```sh
curl -fsSL https://www.carbonhq.com/install.sh | sh
```

`carbon update` shipped in 0.2.0, so the refusal names a command that version
does not have. This is the last release that can happen to.

### New

- **Fork a session from the sidebar.** Right-click a row to carry a
  conversation on twice — in place, or into a worktree of its own. The copy
  opens reading exactly like its source, and the fork is lazy: the row appears
  at once and the CLI only does its half on the first send, so forking costs no
  child process and no waiting. Refused while the source is mid-turn, since a
  fork is taken by reading a transcript a live session is still writing to.

- **`carbon new --from` bases a spawned session on existing work.** Sessions
  always forked from `origin/<default>`, so a spawned session could not see
  what the session that spawned it had just done — putting "have a second model
  review this" out of reach. Takes a session id, a branch or any ref. Still a
  new worktree; only the base moves, and only committed work travels.

- **The sidebar draws lineage as connector rails.** Each level gets its own
  rail and a row elbows onto its parent's, so a grandchild reads as hanging off
  its own parent rather than off the root.

- **A relayed message is drawn as its sender.** A `carbon send` used to land
  looking like something you typed, with the attribution as prose in the text.
  The sender now rides the event itself, above the bubble and clicking through
  to the session that sent it. It gets a generated mark seeded on session id —
  a session is not an account, and the initial-in-a-circle was a people
  fallback standing in for a picture that never existed.

- **`carbon ls` says which session spawned which.** The parent is named on the
  row rather than given a second id column, since most rows have no parent and
  two bare uuids under no header read as noise.

- **`carbon update` upgrades the CLI in place.** Re-running the installer used to
  be the only route, and it reinstalled the same version forever.

### Improved

- **The commit buttons name what they act on.** "commit" on its own reads as a
  topic rather than an instruction; "commit your changes" settles it.

- **`carbon new` no longer takes a worktree name.** An agent has no basis for
  picking one, the app already generates a readable name, and a supplied name
  is one more thing that can collide. Every spawned session still gets a
  worktree.

### Fixed

- **`carbon new` from inside a worktree session named the wrong project.** It
  read the worktree it was standing in rather than the repository, so the new
  session got a directory that never gets created — leaving Changes, commit and
  PR all reading somewhere that does not exist. Silent, because nothing could
  tell that guess apart from a deliberate `--project`.

- **A long path or URL moved every other message sideways.** With no
  whitespace to break on it ran past the bubble and set the scroll width of the
  whole column.

- **Re-running the CLI installer reinstalled 0.1.0 forever.** It asked for a
  pinned tag, and nothing else could push a CLI update — the app's updater
  swaps the `.app` bundle, which the CLI is not in. The installer now resolves
  the newest CLI release itself, and refuses rather than quietly installing
  something ancient when it cannot reach the API.

- **A protocol mismatch names the cure, and the right half of it.** A CLI
  behind the app is told to run `carbon update`; an app behind the CLI is told to
  update the app. Naming the wrong one is worse than naming neither.

- **A running check no longer sits off the row's centre line**, and it outranks
  the working orb rather than the other way around. The orb reports something
  you set going and can read in the transcript; CI reports on its own schedule
  and the row is the only place it lands.

## 0.6.0 · 2026-08-26

### New

- **An agent can fan work out into its own Carbon sessions.** "Work through these
  three issues" now becomes three sessions, each in its own worktree, each a row
  in the sidebar you can open, interrupt and delete like any other. Spawned
  sessions nest under the one that created them, and messages travel both ways —
  a child reporting a summary up and a parent handing extra context down are the
  same command. They inherit the model, effort and permission mode of the
  session that spawned them, and a spawned session may spawn once more but no
  deeper.

  It wants the `carbon` CLI, which the agent installs itself:
  `curl -fsSL https://www.carbonhq.com/install.sh | sh`. The app installs nothing —
  it only names the capability, and the agent gets on with it.

- **⌘⇧← and ⌘⇧→ step the Changes sub-tabs**, the same shape ⌘⇧↑/↓ already steps
  the session list. Clamped rather than wrapped: with two entries, wrapping
  makes both chords do the same thing.

### Fixed

- **The `carbon` install command 404'd.** It resolved GitHub's latest release,
  which the app's own releases take over — so the one command that installs the
  CLI reached a build that never carried it. It now asks for the CLI release by
  name.

## 0.5.3 · 2026-08-25

### New

- **A pull request turning ready to merge says so.** CI reports with nobody
  watching, and the panel's own line going from "Checks not passing" to "Ready
  to merge" is a silent two-word swap you'd only catch by looking. The notice
  is raised whatever you're doing, and only on the transition — a PR already
  ready when the app opens is recorded in silence rather than opening a card
  per landed branch at every launch.

### Fixed

- **Worktree sessions kept their first-prompt title.** Title generation ran in
  the session's own directory, which for a worktree the CLI only creates after
  launch — so the spawn failed into stderr and the fallback stood. Every
  worktree session on disk had one.
- **Deleting a worktree still cost the PR tab.** The session moves to the
  project root when its tree goes, and git's HEAD there is whatever that shared
  checkout is on — usually `main` — so the tab looked the PR up by the wrong
  branch, got nothing back, and hid itself. Sessions settled before this
  release get their tab back on startup.
- **A merge state GitHub hadn't worked out yet read as ready.** It put a merge
  button under a pull request that couldn't take one, and would now have
  sounded a notification for it too.

## 0.5.2 · 2026-08-25

### New

- **The sidebar says which work has landed.** A merged PR now marks its row
  alongside open and draft, so the question the list gets scanned for at the
  end of a day — what can I settle — no longer means opening every session in
  turn. A branch whose first PR merged and whose follow-up is open still reads
  as live work.
- **CI on the row, in the two places it matters.** A running check takes the
  timestamp's slot behind the working orb; a failing one turns the PR's own
  glyph red, because a broken build is a fact about that pull request rather
  than another thing on the row. Passing draws nothing at all — marking every
  green branch green a second time makes the mark that does need reading
  harder to find.
- **⌘R refreshes whichever panel tab you're reading**, the same action as the
  button in the tab row.

### Improved

- **The PR tab keeps its place whatever state the PR is in.** Merging one sent
  it to the end of the row, reshuffling the tabs under the cursor at the moment
  you were looking at what you'd just done. The pane opening itself on a new PR
  now selects that tab too, instead of landing on Changes.
- **The PR buttons stay hidden on a branch holding nothing new.** Level with
  its base and a clean tree means the button opens a pull request with no diff
  in it.
- **Red is for failures worth acting on.** A group header no longer reds
  because one call inside it failed — the failing row says so itself once
  expanded. Across ten sessions of logs, 38 of 45 failed `Bash` calls were the
  agent probing and missing: a guessed path, a glob, a binary check. Red on
  every one made red the transcript's resting state.
- **The worktree card shows itself deleting.** Unlocking, removing and deleting
  the branch run for seconds, and a dead button through all of it read as a
  click that missed.

### Fixed

- **The PR tab looked up the wrong branch and hid itself.** It rebuilt the name
  from a guess made when the session was created, so a `git checkout` inside a
  worktree left it asking GitHub about a branch holding no PR — an empty
  answer, a hidden tab, and nothing said. It reads the branch git reports now.
- **Deleting a worktree took the PR tab with it.** The session's branch was
  cleared alongside the tree, dropping the only record of where its pull
  request lives — exactly when the reader was settling the work.
- **A second edit to the same file could crash the diff.** Highlighted lines
  were cached under the file's name alone, so a longer diff reused the first
  one's and walked off the end mid-render.

## 0.5.1 · 2026-08-24

### New

- **A row of end-of-turn actions, parked behind the composer.** Hover the strip
  above it and Commit, Commit & push, Push and Create PR slide clear. All but
  push send a short prompt rather than running git themselves, so the agent
  writes the message with the context it just worked in and anything that goes
  wrong lands in the transcript like any other tool failure. Push runs
  directly — it has one correct implementation and nothing to decide. Which
  buttons exist follows the tree: dirty gets Commit, clean-and-ahead gets Push
  with a count, and PR buttons stay hidden on the default branch or where the
  branch already has one.
- **Sidebar rows mark a branch that has somewhere to land.** Open PRs are
  emerald, drafts carry the draft glyph, and the whole list costs one `gh` call
  per repository rather than one per row.
- **A screenshot the agent takes is one you can see.** A `Read` of an image
  answers in an image block and no text, so the row used to name a picture and
  show nothing. It now draws it uncropped at reading size, opens into the
  lightbox, and leaves its tool group — "Read 3 files" says nothing useful
  about three screenshots.
- **⌘↓ scrolls the transcript to the bottom.**

### Improved

- **A PR now appears the moment the turn that opened it ends.** The panel used
  to poll only while the PR tab was visible, and that tab hides when there is
  no PR — so the one state that needed a recheck could never recover on its
  own, and a PR stayed invisible until you switched sessions and came back.
- **The delete-worktree dialog stays open while git works.** Unlocking,
  removing and deleting the branch take seconds on a large tree, and a dialog
  that closed on the click left the app looking idle.

### Fixed

- **Links in the transcript opened nothing.** The link-safety modal confirmed
  through `window.open`, which a Tauri webview ignores without a word — Copy
  link worked, Open did not.
- **A session that read images carried them twice.** The CLI repeats the bytes
  on a sidecar field that was being persisted verbatim: 12MB of base64 in one
  14MB log, read whole on every open, drawing nothing.
- **A default branch with a slash in it broke the handoff row.** `release/current`
  was cut to `current`, which matches no branch, so the row read the default
  branch as a feature branch and offered a PR against the branch already
  checked out.

## 0.5.0 · 2026-08-23

### New

- **A session's worktree can be deleted, and the chat survives it.** Nothing
  else cleans these up — the CLI never sweeps a tree it made with
  `--worktree` — so every one Carbon spawned sat there after the work landed.
  Settling a task now offers removal on a card that expires into keeping it,
  the settled bar carries a button for later, and deleting a session takes its
  worktree with it. The transcript, the log and the session itself stay; only
  the directory goes.
- **The dialog counts what would be lost first** — commits no other branch or
  remote holds, and uncommitted files — so a tree with work still in it says
  so before you answer. A tree another session is working in right now is
  refused outright.
- **A commit's own message, above its diff.** The history row holds the subject
  alone, so a commit whose reasoning is in its body read as a bare headline.
  Clamped to two lines, with "Show more" only where two genuinely don't hold
  it.

### Improved

- **⇧⇥ cycles effort now, not permission mode.** Permission gets set once and
  left; effort is the dial you reach for mid-work, so it takes the cheapest
  chord. `low` stays out of the cycle and pickable from the menu — a blind
  chord shouldn't make the model worse at the job. The toolbar is reordered to
  match: model first, permission last.
- **The sidebar's pin action and search are parked.** Neither was wired to
  anything you could use, so neither is drawn.

## 0.4.0 · 2026-08-22

### New

- **The main column has tabs now, and Chat is one of them.** Beside it sits
  **Changes** — a read-only view of the session's whole repository: the files
  you have uncommitted against HEAD, the branch's history, and the selected
  file's diff in its own pane. ⌘1 and ⌘2 switch between them, and the
  transcript is hidden rather than torn down, so scroll position and every
  diff you had open survive the flip.
- **Split or unified diffs**, toggled in the pane and remembered. Split is the
  default — it's what you get in every other git client.
- **A face on every commit**, resolved from the author's email.

### Improved

- **The right pane's Changes tab still answers the older question** — what did
  *this turn* do. The new view follows the branch instead. Two surfaces, not a
  duplicate.

### Fixed

- **A review that left only file comments showed nothing.** Inline comments
  live in their own list and the review holding them comes back with an empty
  body, so the panel dropped the envelope and the whole conversation with it.
  A review row now opens onto its file comments, and each of those onto its
  replies.
- **One long file path in a bot's table pushed every other column off the
  pane.** Table cells wrap anywhere now.
- **A fresh `git init` with nothing committed** said it wasn't a repository and
  hid its files. It now reads as what it is: every file an addition.

### Note

The repo view reads and never writes. Committing and pushing stay with the
conversation next door, which is where the work is being made.

## 0.3.0 · 2026-08-22

### New

- **A PR tab in the right pane**, beside Changes and Subagents. It shows merge
  readiness, the checks on the tip commit, and the review and bot comments as
  one timeline. When a session's branch has an open PR the tab leads the row
  and the panel toggle turns green — at that point the work is about landing,
  not about the last turn.
- **Merging, from the app.** The button names the method — merge, squash or
  rebase — in its own menu, and arms a confirm before it does anything. A draft
  can be marked ready and a closed PR reopened.
- **A dock badge for what's waiting**, counting the same rows the sidebar rail
  marks: turns you haven't read, and sessions blocked on an answer.

### Fixed

- **Desktop notifications were silent.** They fire only when you're in another
  app, which is exactly where the in-app sound can't reach you. A question now
  sounds different from a finished turn.

### Note

The PR tab runs on the `gh` CLI, so it uses the login and enterprise host you
already have. Without `gh`, or on a checkout with no GitHub remote, the tab
stays hidden; logged out, it says so rather than erroring.

## 0.2.0 · 2026-08-21

### New

- **A session tells you when it wants you.** A turn finishing, a permission
  request and a question each announce themselves once, on the channel that
  suits where you are: a desktop notification when Carbon isn't focused, a card
  in the corner when it is focused but that session is off screen, and nothing
  at all when you're already looking at the transcript. Clicking the desktop
  notification opens the session it came from.
- **⌘G opens the oldest card** without reaching for it. The card names what is
  wanted — "Needs permission", "Task finished" — and leaves on its own.
- **The sidebar marks both states, in two colours.** Green means a turn
  finished and you haven't read it, and clears when you look. Yellow means the
  session is waiting on an answer, and only answering clears it.
- **A sound when a session settles**, alongside the card.

### Note

macOS asks for notification permission the first time Carbon posts one. Deny it
and the in-app card and the sidebar marks still work — the desktop banner is
the only thing lost.

## 0.1.2 · 2026-08-15

### New

- **The window is glass.** The desktop shows through the transcript, while
  cards, menus and the composer keep their own fill — so the wallpaper reads as
  the room the app sits in rather than a wash over the text. Fullscreen drops
  it, since there's nothing behind a fullscreen window to show through.
- **A scroll-to-bottom button.** Scrolling up unpins the transcript for good,
  so a session that kept growing left no way back to the live end but a drag.

### Fixed

- **The titlebar drags the window again.** Every drag was being rejected before
  it started, and the parts of the bar carrying a label — session title, project
  name, branch — were dead to the pointer even once it wasn't.
- **Long paths in the file and command pickers no longer spill past the row.**
  They ellipsize.
- **The send hint hides while a picker is open.** It sat behind the list, and it
  was untrue there anyway: Enter completes the highlighted row.

### Improved

- **Stepping between sessions is ⌘⇧↑/↓**, was ⌘⌥↑/↓.
- **Shift+Tab is stated on the permission button's tooltip**, rather than only
  inside the menu it opens — where the modes already are.

## 0.1.1 · 2026-08-14

### New

- **Check for Updates… in the app menu.** Answers either way: "Up to date" or
  "Couldn't check", rather than going quiet the way the background check does.
  A check nobody asked for stays silent; one you asked for doesn't.
- **Stop now stops background tasks.** Stopping a turn left backgrounded tasks
  running, so the session sat busy until they drained on their own. Stop now
  interrupts the turn and stops each outstanding task.
- **You can send while a background task runs.** A prompt typed with a task
  outstanding was queued behind a turn boundary that a background shell never
  produces, so it sat there. It sends now.
- **Confetti when a session settles**, on the same beat as the sound.

### Fixed

- **Esc no longer leaves fullscreen.** With the composer unfocused, Esc fell
  through to the webview, which macOS reads as "leave fullscreen" — so the
  window resized instead of the key cancelling anything.
- **The blocked-install reason moved into a tooltip.** It sat under the button
  as a standing line of prose, which read as a permanent second row.

## 0.1.0 · 2026-08-14

First stable release.

### New

- In-app updates on a stable and a beta channel, with the app checking on launch
  and every six hours and installing on request.
- Quitting asks first, so a turn in flight isn't killed by a stray ⌘Q.
