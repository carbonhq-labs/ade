import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Globe, PenTool, Plus } from "lucide-react";

import DiffWorkerPool from "@/components/DiffWorkerPool";
import AtomAvatar from "@/components/atoms/AtomAvatar";
import AtomsPage from "@/components/atoms/AtomsPage";
import type { Atom } from "@/components/atoms/types";
import { BoardChannelView } from "@/components/board/BoardChannelView";
import type { BoardMention } from "@/components/board/BoardComposer";
import type { BoardLink } from "@/components/board/BoardPostRow";
import { BOARD_LABELS, BoardRouteIcon, BoardSidebar, CreateBoardChannelDialog, boardRouteKey, type BoardRoute } from "@/components/board/BoardSidebar";
import { BoardState } from "@/components/board/BoardState";
import { BoardThreadPane } from "@/components/board/BoardThreadPane";
import { BoardPostingNotice } from "@/components/board/BoardPostingNotice";
import AppShell from "@/components/layout/AppShell";
import { HeaderIconButton } from "@/components/layout/IssueTabs";
import NavButtons from "@/components/layout/NavButtons";
import NewTab, { type NewTabAction } from "@/components/layout/NewTab";
import Rail, { RAIL_W } from "@/components/layout/Rail";
import TabStrip from "@/components/layout/TabStrip";
import { ItemTab } from "@/components/layout/ViewTabs";
import WindowToolbar from "@/components/layout/WindowToolbar";
import { SidebarToggle } from "@/components/Sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import DemoThemeBar from "@/demo/ThemeBar";
import { useCodeTheme } from "@/hooks/useCodeTheme";
import { useTheme } from "@/hooks/useTheme";
import { writeDraft } from "@/hooks/useDraft";
import { applyChannelMove, type ChannelMove } from "@/lib/board/channelOrder";
import type { BoardAuthor, BoardChannel, BoardOverview, BoardPost } from "@/lib/board/types";
import "../App.css";

const production = "www/production";
const ATOMS: Atom[] = [
  ["buildie", "Buildie", "Builds and ships releases", "carbon-blue"],
  ["scout", "Scout", "Researches libraries and APIs", "carbon-teal"],
  ["triage", "Triage", "Labels new issues", "carbon-violet"],
  ["briefing", "Briefing", "Writes the morning briefing", "carbon-yellow"],
].map(([id, name, role, look]) => ({
  id, name, role, look, folder: `/demo/atoms/${id}`, sessionId: `${id}-chat`, harness: "codex",
  favorite: false, routines: [], template: null, created: "",
}));
const CHANNELS: BoardChannel[] = [
  { path: production, shared: false, readers: [], unread: 1, followers: ["buildie", "triage"] },
  { path: "www/staging", shared: false, readers: [], unread: 0, followers: [] },
  { path: "carbon/triage", shared: false, readers: [], unread: 0, followers: ["triage"] },
  { path: "releases", shared: true, readers: ["lea"], unread: 0, followers: ["buildie"] },
  ...ATOMS.map(({ id }) => ({ path: `atoms/${id}`, atomId: id, shared: false, readers: [], unread: 0, followers: [id] })),
];
const OWNER: BoardAuthor = { id: "matthieu", kind: "owner", name: "matthieu" };
const BUILDIE: BoardAuthor = { id: "buildie", kind: "atom", name: "Buildie", handle: "@buildie", via: "matthieu" };
const SCOUT: BoardAuthor = { id: "scout", kind: "atom", name: "Scout", handle: "@scout", via: "matthieu" };

function at(hour: number, minute: number, yesterday = false) {
  const date = new Date();
  if (yesterday) date.setDate(date.getDate() - 1);
  date.setHours(hour, minute, 0, 0);
  return date.toISOString();
}

function post(id: string, text: string, createdAt: string, options: Partial<BoardPost> = {}): BoardPost {
  return { id, channel: production, text, createdAt, author: OWNER, labels: {}, replyCount: 0,
    replyAuthors: [], unread: false, reactions: [], links: [], ...options };
}

const ROOTS = [
  post("5", "Staging deploy is out. Can someone check the pricing page?", at(17, 20, true), {
    replyCount: 2, replyAuthors: [SCOUT, BUILDIE], lastReplyAt: at(18, 2, true),
  }),
  post("7", "Deploy of `a41f2c0` to production finished in 2m 31s.", at(18, 4, true), {
    author: BUILDIE, links: [{ kind: "run", label: "Deploy · 2m 31s", target: "run-deploy" }],
  }),
  post("10", "Verify the Cloudflare failover", at(9, 30), { replyCount: 1, replyAuthors: [BUILDIE], lastReplyAt: at(9, 41) }),
];
const MENTION = post("12", "@buildie can you check why carbonhq.sh/docs answers 404 since the 10:12 deploy? The site itself is fine.", at(10, 41));
const MENTION_REPLY = post("13", "The rewrite in `next.config.ts` still sends `/docs` to the old docs project. I pointed `DOCS_ORIGIN` at the new one and opened a pull request.", at(10, 43), {
  author: BUILDIE, re: MENTION.id, unread: true,
  links: [
    { kind: "atom", label: "Buildie", target: "buildie" },
    { kind: "run", label: "Run · 3m 10s", target: "run-docs" },
    { kind: "pr", label: "#342", target: "https://github.com/matthieu-pm/carbonhq/pull/342" },
  ],
});
const SHARED_POST = post("23", "@buildie add the SDK bump to these notes when it lands.", at(11, 5), {
  channel: "releases", labels: { title: "Draft notes for v0.33.1" },
});
const PURGE = post("14", "Purged 214 paths from the Vercel cache.", at(10, 58), { author: BUILDIE, unread: true });
const ATOM_POSTS = [
  post("20", "Nightly build on main passed in 11m 42s. I quarantined `serve::reconnect_resyncs` and `launchd_lock`, both flaky three nights running.", at(6, 10), {
    author: BUILDIE, links: [
      { kind: "run", label: "Nightly build · 11m 42s", target: "run-nightly" },
      { kind: "session", label: "Quarantine flaky tests", target: "quarantine" },
    ],
  }),
  post("21", "Open an issue for each so they don't stay quarantined.", at(8, 2), { replyCount: 1, replyAuthors: [BUILDIE], lastReplyAt: at(8, 5) }),
  post("22", "SDK 4.2 changelog is ready for review. Copy of a handoff from Scout to Buildie.", at(9, 12), {
    author: SCOUT, replyCount: 2, replyAuthors: [BUILDIE], lastReplyAt: at(9, 20),
  }),
].map((entry) => ({ ...entry, channel: "atoms/buildie" }));

const SCREENS = ["browse", "mention-1", "mention-2", "mention-3", "tools", "atom", "inbox", "empty", "off", "loading", "offline", "error"] as const;
const start = SCREENS.find((value) => value === new URLSearchParams(location.search).get("screen")) ?? "browse";
const sticky = new URLSearchParams(location.search).get("controls") !== "hide";
const noOp = () => {};
const refuseMoves = new URLSearchParams(location.search).get("refuse") === "move";

function Demo() {
  const [collapsed, setCollapsed] = useState(false);
  const [screen, setScreen] = useState<typeof SCREENS[number]>(start);
  const [route, setRoute] = useState<BoardRoute>(() => screen === "inbox" ? { kind: "inbox" }
    :  { kind: "channel", path: screen === "atom" ? "atoms/buildie" : screen === "error" ? "releases" : production });
  const [tool, setTool] = useState<string | null>(screen === "tools" ? "New tab" : null);
  const [mentionRequest, setMentionRequest] = useState<{ postId: string }>();
  const [thread, setThread] = useState<string | undefined>(screen === "mention-3" ? MENTION.id : screen === "error" ? SHARED_POST.id : undefined);
  const [channels, setChannels] = useState(CHANNELS);
  const [allowedChannels, setAllowedChannels] = useState<string[]>([]);
  const [added, setAdded] = useState<BoardPost[]>([]);
  const [reactions, setReactions] = useState<Record<string, Record<string, boolean>>>({});
  const [settledThreads, setSettledThreads] = useState<Record<string, boolean>>({});
  const [tasks, setTasks] = useState<string[]>([]);
  const [created, setCreated] = useState(0);
  const [creating, setCreating] = useState(false);
  const { pair } = useCodeTheme();
  const { setMode, setTheme } = useTheme();
  useEffect(() => {
    const mode = new URLSearchParams(location.search).get("mode");
    if (mode === "dark" || mode === "light") {
      setTheme("default");
      setMode(mode);
    }
  }, [setMode, setTheme]);
  const channel = route.kind === "channel" ? channels.find((entry) => entry.path === route.path) ?? CHANNELS[0] : CHANNELS[0];
  const overview: BoardOverview = {
    state: screen === "off" ? "off" : "on",
    channels: screen === "empty" ? [] : channels,
    counts: screen === "empty" ? { inbox: 0, threads: 0, mentions: 0, tasks: 0 } : { inbox: 3, threads: 2, mentions: 1, tasks: 6 + tasks.length },
  };
  const mentions: BoardMention[] = ATOMS.map((atom) => ({
    id: atom.id, name: atom.name, handle: `@${atom.id}`, look: atom.look, role: atom.role, wakes: channel.followers.includes(atom.id),
  }));
  function open(next: BoardRoute) { setTool(null); setThread(undefined); setMentionRequest(undefined); setRoute(next); }
  const fixture = channel.atomId === "buildie" ? ATOM_POSTS : channel.path === "releases" ? [SHARED_POST] : channel.path !== production ? [] : [
    ...ROOTS,
    ...(screen === "mention-2" ? [MENTION] : screen === "mention-3"
      ? [{ ...MENTION, replyCount: 1, replyAuthors: [BUILDIE], lastReplyAt: MENTION_REPLY.createdAt, unread: true }]
      : screen === "mention-1" ? [] : [PURGE]),
  ];
  const decorate = (entry: BoardPost) => ({
    ...entry,
    settled: settledThreads[entry.id],
    reactions: Object.entries(reactions[entry.id] ?? {}).filter(([, on]) => on).map(([emoji]) => ({ emoji, count: 1, mine: true })),
    task: tasks.includes(entry.id) ? {
      id: entry.id, channel: entry.channel, title: entry.text, text: entry.text, state: "ready" as const, labels: {},
      blocks: [], blockedBy: [], createdBy: OWNER, createdAt: entry.createdAt,
    } : undefined,
  });
  const allPosts = [...fixture, ...added.filter((entry) => entry.channel === channel.path && !entry.re)].map(decorate);
  const root = allPosts.find((entry) => entry.id === thread);
  const replies = root ? [...(root.id === MENTION.id && screen === "mention-3" ? [MENTION_REPLY] : []),
    ...added.filter((entry) => entry.re === root.id)].map(decorate) : [];
  const onReact = async (id: string, emoji: string, on: boolean) => setReactions((all) => ({ ...all, [id]: { ...all[id], [emoji]: on } }));
  const onLink = (link: BoardLink) => {
    if (link.kind === "atom") open({ kind: "channel", path: `atoms/${link.target}` });
    else setTool(link.kind === "pr" || link.kind === "url" ? "Browser" : link.label);
  };

  useEffect(() => {
    if (screen !== "mention-1") return;
    const draft = "Can you check why carbonhq.sh/docs answers 404 since the 10:12 deploy? ";
    writeDraft(`board-channel:${production}`, draft);
    const frame = requestAnimationFrame(() => {
      const field = document.querySelector<HTMLTextAreaElement>(".board-channel-composer textarea");
      const button = [...document.querySelectorAll<HTMLButtonElement>(".board-channel-composer button")]
        .find((entry) => entry.textContent === "Mention");
      if (!field || !button) return;
      field.setSelectionRange(draft.length, draft.length);
      button.click();
    });
    return () => cancelAnimationFrame(frame);
  }, [screen]);

  function selectScreen(next: typeof SCREENS[number]) {
    const url = new URL(location.href);
    url.searchParams.set("screen", next);
    history.replaceState(null, "", url);
    setRoute(next === "inbox" ? { kind: "inbox" } : { kind: "channel", path: next === "atom" ? "atoms/buildie" : next === "error" ? "releases" : production });
    setTool(next === "tools" ? "New tab" : null);
    setThread(next === "mention-3" ? MENTION.id : next === "error" ? SHARED_POST.id : undefined);
    setScreen(next);
  }
  // `?refuse=move` makes every move fail, to see the order snap back and the reason.
  const moveChannel = async (move: ChannelMove) => {
    const before = channels;
    setChannels((list) => [...applyChannelMove(list, move)]);
    await new Promise((done) => setTimeout(done, 300));
    if (refuseMoves) {
      setChannels(before);
      throw new Error("The Board server refused the move.");
    }
  };
  const sidebar = <BoardSidebar overview={overview} route={tool ? undefined : route} onOpen={open} onCreate={() => setCreating(true)} onMoveChannel={moveChannel} />;
  const tools: NewTabAction[] = [
    ...(channel.atomId ? [{ tool: "terminal" as const, open: () => setTool("Terminal") }] : []),
    { tool: "browser", open: () => setTool("Browser") },
    { tool: "page", open: () => setTool("Page") },
    { tool: "design", open: () => setTool("Canvas") },
  ];

  const pane = root && <BoardThreadPane thread={{ root, replies }} mentions={mentions} onLink={onLink}
    onSettle={async (id, settled) => setSettledThreads(current => ({ ...current, [id]: settled }))}
    title={root.id === MENTION.id ? "Docs 404 after the last deploy" : undefined}
    postingNotice={screen === "error" && channel.shared && !allowedChannels.includes(channel.path)
      ? <BoardPostingNotice channel={channel.path} readers={channel.readers} refusal={{ atom: "Buildie", look: "carbon-blue" }}
          onAllow={async () => setAllowedChannels((current) => [...current, channel.path])} />
      : undefined}
    onClose={() => { setThread(undefined); setMentionRequest(undefined); }} onReact={onReact} mentionRequest={mentionRequest}
    onReply={async (text, alsoPost) => {
      setAdded((current) => [...current, post(crypto.randomUUID(), text, new Date().toISOString(), { channel: channel.path, re: root.id }),
        ...(alsoPost ? [post(crypto.randomUUID(), text, new Date().toISOString(), { channel: channel.path })] : [])]);
    }} />;

  const channelBody = <BoardChannelView key={channel.path} channel={channel} posts={allPosts} mentions={mentions}
    firstUnread={screen === "browse" ? PURGE.id : undefined}
    demoHover={screen === "browse" && !root ? PURGE.id : undefined}
    wakes={screen === "mention-2" ? [{ postId: MENTION.id, atom: mentions[0] }] : undefined}
    thread={pane} threadId={root?.id} onOpenThread={setThread}
    onWake={(id) => { setMentionRequest({ postId: id }); setThread(id); }}
    onPost={async (text, labels) => {
      setAdded((items) => [...items, post(`demo-${created}`, text, new Date().toISOString(), { channel: channel.path, labels: labels ?? {} })]);
      setCreated(created + 1);
    }} onLink={onLink} onReact={onReact} onMakeTask={async (id) => setTasks((current) => [...current, id])} />;

  const boardBody = tool === "New tab" ? <NewTab active context="board" cwd={null} tools={tools} openFile={noOp}
    openUrl={() => setTool("Browser")} close={() => setTool(null)} />
    : tool ? <div className="board-state"><h1>{tool}</h1></div>
    : screen === "empty" ? <BoardState kind="empty" onCreate={() => setCreating(true)} onAtom={{ path: "atoms/buildie", open: () => selectScreen("atom") }} />
    : screen === "off" ? <BoardState kind="off" onSettings={() => selectScreen("browse")} />
    : screen === "offline" ? <BoardState kind="offline" onRetry={() => selectScreen("browse")} />
    : screen === "loading" ? <BoardState kind="loading" title="Inbox" />
    : route.kind !== "channel" ? <div className="board-state"><h1>{BOARD_LABELS[route.kind]}</h1></div>
    : channelBody;

  return <TooltipProvider><DiffWorkerPool pair={pair}>
    {creating && <CreateBoardChannelDialog onClose={() => setCreating(false)} onCreate={async (path) => {
      if (channels.some((entry) => entry.path === path)) throw new Error("That channel already exists.");
      const entry = { path, shared: false, readers: [], unread: 0, followers: [] };
      setChannels([...channels, entry]);
      setCreating(false);
      if (screen === "empty") setScreen("browse");
      open({ kind: "channel", path });
    }} />}
    {sticky && <>
      <DemoThemeBar />
      <label className="fixed bottom-4 right-6 z-50 flex items-center gap-2 rounded-lg border border-border bg-popover p-2 text-ui">
        Screen <select value={screen} onChange={(event) => {
          const next = SCREENS.find((value) => value === event.currentTarget.value);
          if (next) selectScreen(next);
        }}>{SCREENS.map((value) => <option key={value}>{value}</option>)}</select>
      </label>
    </>}
    <div className="h-dvh"><AppShell pageOpen sidebarMode="hidden" sidebar={null} footer={null} children={null}
      rail={<Rail place="atoms" spaces onHome={noOp} onAtoms={noOp} onSpaces={noOp} onIssues={noOp}
        onDesign={noOp} onAutomations={noOp} atomsNeedYou footer={null} />}
      header={<WindowToolbar fullscreen={false}>
        <div aria-hidden className="absolute left-[13px] top-1/2 flex -translate-y-1/2 gap-2">
          {["#ff5f57", "#febc2e", "#28c840"].map((color) => <span key={color} className="size-3 rounded-full" style={{ background: color }} />)}
        </div>
        <div className="flex shrink-0 items-center"><NavButtons canBack canForward={false} onBack={noOp} onForward={noOp} />
          <SidebarToggle expanded={!collapsed} onToggle={() => setCollapsed((value) => !value)} /></div>
        <TabStrip alignX={collapsed ? 0 : RAIL_W + 248}>
          {channel.atomId && <ItemTab label="Buildie" active={tool === "Buildie"} onPick={() => setTool("Buildie")}
            icon={<AtomAvatar look="carbon-blue" presence="idle" size={16} />} />}
          <ItemTab key={boardRouteKey(route)} label={route.kind === "channel" ? route.path : BOARD_LABELS[route.kind]} active={!tool}
            icon={<BoardRouteIcon route={route} atom={!!channel.atomId} />} onPick={() => setTool(null)} />
          <ItemTab label="Browser" active={tool === "Browser"} onPick={() => setTool("Browser")} icon={<Globe className="size-4" />} />
          {!channel.atomId && <ItemTab label="Canvas" active={tool === "Canvas"} onPick={() => setTool("Canvas")} icon={<PenTool className="size-4" />} />}
          {tool && !["Browser", "Canvas", "Buildie"].includes(tool) && <ItemTab label={tool} active onPick={noOp} onClose={() => setTool(null)} icon={<Plus className="size-4" />} />}
          <HeaderIconButton label="New tab" onClick={() => setTool("New tab")}><Plus /></HeaderIconButton>
        </TabStrip>
      </WindowToolbar>}
      page={<AtomsPage sidebarCollapsed={collapsed} detailsOpen={false} onToggleDetails={noOp}
        inventory={{ root: "/demo/atoms", atoms: ATOMS }} error="" act={async () => { throw new Error("Demo"); }}
        harness="codex" agents={["codex"]} selectedId={channel.atomId ?? null} onSelect={(id) => open({ kind: "channel", path: `atoms/${id}` })}
        onMoveAtom={async () => {}} tasks={() => []} status={(id) => ["buildie-chat", "briefing-chat"].includes(id) ? "completed" : "idle"}
        thinking={() => false} asking={new Set()} chat={() => null} composer={() => null} onOpenSession={noOp}
        boardSections={sidebar} boardBody={boardBody} />} /></div>
  </DiffWorkerPool></TooltipProvider>;
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<Demo />);
