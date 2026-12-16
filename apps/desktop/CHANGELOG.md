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

## 0.1.1 · 2026-12-13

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

## 0.1.0 · 2026-12-13 · notify

### New

- **Carbon for Mac and the CLI are stable.** Both ship as 0.1.0. The Mac app includes the CLI. On a standalone machine, run `carbon update`.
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
