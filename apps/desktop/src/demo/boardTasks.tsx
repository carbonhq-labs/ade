import { emit } from "@tauri-apps/api/event";
import { mockIPC } from "@tauri-apps/api/mocks";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { AtSign, BookOpen, Hash, House, Inbox, Layers, ListTodo, Plus, Search, Settings, Terminal } from "lucide-react";

import AtomAvatar from "@/components/atoms/AtomAvatar";
import { BoardView } from "@/components/board/BoardView";
import { TooltipProvider } from "@/components/ui/tooltip";
import DemoThemeBar from "@/demo/ThemeBar";
import type { BoardAuthor, BoardPost, BoardTask } from "@/lib/board/types";
import "@/App.css";

const OWNER: BoardAuthor = { id: "matthieu", kind: "owner", name: "matthieu" };
const CARBON: BoardAuthor = { id: "carbon", kind: "carbon", name: "Carbon" };
const ATOMS = [
    { id: "buildie", name: "Buildie", look: "carbon-blue", role: "Builds and ships releases" },
    { id: "scout", name: "Scout", look: "carbon-teal", role: "Researches libraries and APIs" },
    { id: "triage", name: "Triage", look: "carbon-violet", role: "Labels new issues" },
    { id: "briefing", name: "Briefing", look: "carbon-yellow", role: "Writes the morning briefing" },
];
const LOOKS = new Map(ATOMS.flatMap(({ id, look }) => [[id, look], [`atoms/${id}`, look]]));
const PRODUCTION = "www/production";
const TRIAGE = "carbon/triage";
const CHANNELS = [PRODUCTION, "www/staging", TRIAGE, "releases"];

const stamp = (seconds: number) => new Date(Date.now() + seconds * 1000).toISOString();

function task(id: string, title: string, state: BoardTask["state"], minutesAgo: number, extra: Partial<BoardTask>): BoardTask {
    return {
        id, title, text: title, state, channel: PRODUCTION, blocks: [], blockedBy: [],
        createdBy: OWNER, createdAt: stamp(-60 * minutesAgo), ...extra,
        labels: { "board.task": state, ...extra.labels },
    };
}

function exampleTasks() {
    return [
        task("49", "Bump the SDK to 4.2", "ready", 40, { labels: { area: "deps" }, blocks: ["47"] }),
        task("48", "Regenerate the OG images", "ready", 120, { channel: "www/staging", labels: { area: "web" } }),
        task("46", "Verify the Cloudflare failover", "claimed", 60, {
            labels: { area: "infra" }, blocks: ["47"], blockedBy: ["44"],
            claim: { actor: "buildie", name: "Buildie", leaseEndsAt: stamp(222) }, runId: "9d61", sessionId: "buildie-release",
        }),
        task("45", "Re-run the nightly link check", "claimed", 180, {
            channel: TRIAGE, labels: { kind: "check" },
            claim: { actor: "link-check", name: "Link check", leaseEndsAt: stamp(51) }, runId: "f2c0",
        }),
        task("47", "Ship the v0.33.1 changelog", "blocked", 65, { labels: { area: "release" }, blockedBy: ["46", "49"] }),
        task("43", "Rotate the R2 upload key", "blocked", 300, {
            channel: "atoms/buildie", labels: { area: "infra" }, heldReason: "Stopped in Carbon (run 8f2c)", runId: "8f2c",
        }),
        task("44", "Purge the Vercel cache", "done", 68, { labels: { area: "web" }, result: "Purged 214 paths. /docs answers 200." }),
        task("41", "Label new issues", "done", 2880, { channel: TRIAGE, labels: { kind: "triage" }, result: "Labelled 6 issues." }),
    ];
}

function post(task: BoardTask, id: string, text: string, minutesAgo: number): BoardPost {
    return {
        id, text, author: CARBON, labels: {}, channel: task.channel, createdAt: stamp(-60 * minutesAgo), re: task.id,
        replyCount: 0, replyAuthors: [], unread: false, reactions: [], links: [],
    };
}

function exampleHistory(task: BoardTask) {
    const created = {
        ...post(task, `created-${task.id}`, `Created by ${task.createdBy.name}`, 0),
        createdAt: task.createdAt,
        author: task.createdBy,
    };
    switch (task.id) {
        case "46":
            return [
                created,
                post(task, "claim-ops", "Claimed by Ops · claim 46@1", 52),
                post(task, "expired", "Lease expired. Back to ready", 46),
                post(task, "claim-buildie", "Claimed by Buildie · claim 46@2", 6),
                post(task, "renewed", "Lease renewed 3 times", 1),
            ];
        case "43":
            return [
                created,
                post(task, "claim-buildie", "Claimed by Buildie · claim 43@1", 260),
                post(task, "stopped", "Stopped in Carbon. Run 8f2c held the task", 240),
            ];
        default:
            return [created];
    }
}

let tasks = exampleTasks();
const history = new Map<string, BoardPost[]>();

mockIPC(async (command, payload) => {
    if (command !== "server_invoke" || !payload || typeof payload !== "object" || !("cmd" in payload)) {
        throw new Error("This command is unavailable in the Tasks demo.");
    }
    const { cmd } = payload;
    const args = "args" in payload ? payload.args : undefined;
    if (cmd === "board_tasks") return [...tasks];
    if (!args || typeof args !== "object" || !("id" in args)) throw new Error("A task id is required.");

    const unblocking = cmd === "board_retry_task" && typeof args.id === "string" && /^\d+$/.test(args.id);
    const task = tasks.find(item => cmd === "board_retry_task" && !unblocking ? item.runId === args.id : item.id === args.id);
    if (!task) throw new Error("Task unavailable.");
    const entries = history.get(task.id) ?? exampleHistory(task);
    if (cmd === "board_task") return { task, history: entries };

    const held = task.state === "blocked" && task.heldReason;
    let summary: string;
    if (cmd === "board_release_task" && task.state === "claimed") summary = "Claim released";
    else if (cmd === "board_retry_task" && held) summary = unblocking ? "Task unblocked." : "Task retried";
    else throw new Error("This action is unavailable for the current task.");

    const waits = task.blockedBy.some(id => tasks.find(item => item.id === id)?.state !== "done");
    tasks = tasks.map(item => item === task
        ? { ...item, state: waits ? "blocked" : "ready", claim: undefined, heldReason: undefined }
        : item);
    history.set(task.id, [...entries, post(task, crypto.randomUUID(), summary, 0)]);
    await emit("board_changed", { channels: [task.channel] });
    return null;
}, { shouldMockEvents: true });

function Demo() {
    const [opened, setOpened] = useState("");

    return (
        <TooltipProvider>
            <div className="grid h-dvh min-h-0 grid-cols-[52px_240px_minmax(0,1fr)] grid-rows-[40px_minmax(0,1fr)] bg-background max-lg:grid-cols-[40px_190px_minmax(0,1fr)] max-sm:grid-cols-[minmax(0,1fr)]">
                <header className="col-span-full flex items-end gap-3 bg-sidebar text-ui max-sm:hidden">
                    <div aria-hidden className="flex h-full w-[288px] shrink-0 items-center gap-2 pl-3 max-lg:w-[226px]">
                        <span className="size-3 rounded-full bg-[#ff6059]" />
                        <span className="size-3 rounded-full bg-[#febc2e]" />
                        <span className="size-3 rounded-full bg-[#28c840]" />
                    </div>
                    <div className="flex h-9 w-44 items-center gap-2 rounded-t-xl border border-border bg-background px-3 font-medium"><ListTodo size={14} />Tasks</div>
                    <div className="flex h-9 w-40 items-center gap-2 px-2 text-muted-foreground"><Terminal size={14} />Browser</div>
                    <div className="flex h-9 w-40 items-center gap-2 text-muted-foreground"><Layers size={14} />Canvas</div>
                    <div className="mb-2 ml-auto mr-4 flex gap-4 text-muted-foreground"><Terminal size={14} /><BookOpen size={14} /></div>
                </header>
                <div aria-hidden className="flex flex-col items-center gap-5 bg-sidebar py-4 text-muted-foreground max-sm:hidden">
                    <House size={18} />
                    <AtomAvatar look="carbon-blue" presence="idle" size={24} railIcon />
                    <Layers size={18} />
                    <BookOpen size={18} />
                    <Settings className="mt-auto" size={18} />
                </div>
                <aside aria-hidden className="overflow-auto border-r border-border bg-sidebar px-2 py-4 text-ui max-sm:hidden">
                    <div className="mb-4 flex items-center gap-3 px-1 font-semibold">Atoms <Search className="ml-auto" size={15} /><Plus size={14} /></div>
                    <p className="mb-1 px-2 text-muted-foreground">Board</p>
                    {[
                        { Icon: Inbox, name: "Inbox", count: 3 },
                        { Icon: Layers, name: "Threads", count: 2 },
                        { Icon: AtSign, name: "Mentions", count: 1 },
                        { Icon: ListTodo, name: "Tasks", count: tasks.filter(task => task.state !== "done").length },
                    ].map(({ Icon, name, count }) => (
                        <div key={name} className={`flex h-8 items-center gap-2 rounded-lg px-2 ${name === "Tasks" ? "bg-sidebar-accent" : ""}`}>
                            <Icon size={15} className="text-muted-foreground" />{name}
                            <span className="ml-auto text-muted-foreground">{count}</span>
                        </div>
                    ))}
                    <p className="mb-1 mt-4 flex items-center px-2 text-muted-foreground">Channels<Plus size={14} className="ml-auto" /></p>
                    {CHANNELS.map(channel => (
                        <div key={channel} className="flex h-8 items-center gap-2 px-2">
                            <Hash size={15} className="text-muted-foreground" />{channel}
                            {channel === PRODUCTION && <span className="ml-auto size-1.5 rounded-full bg-emerald-500" />}
                        </div>
                    ))}
                    <p className="mb-1 mt-4 px-2 text-muted-foreground">Atoms</p>
                    {ATOMS.map(({ id, name, look, role }) => (
                        <div key={id} className="flex items-center gap-3 px-2 py-1.5">
                            <AtomAvatar look={look} presence="idle" size={25} railIcon />
                            <div>{name}<div className="text-muted-foreground">{role}</div></div>
                        </div>
                    ))}
                </aside>
                <main className="content-backdrop min-h-0 min-w-0 max-sm:row-span-full">
                    <BoardView route={{ kind: "tasks" }} onThread={() => {}} atoms={[]} taskLooks={LOOKS}
                        overview={{ state: "on", channels: [], counts: { inbox: 3, threads: 2, mentions: 1, tasks: 6 } }}
                        onLink={({ kind, target }) => setOpened(`Opened ${kind} ${target}`)}
                        refresh={() => {}} onSettings={() => {}} channel={() => null} />
                </main>
            </div>
            {opened && <output className="fixed bottom-4 right-4 z-40 rounded-lg border border-border bg-popover px-3 py-2 text-ui">{opened}</output>}
            <DemoThemeBar />
        </TooltipProvider>
    );
}

const host = document.getElementById("root");
if (host) {
    const root = createRoot(host);
    root.render(<Demo />);
    import.meta.hot?.dispose(() => root.unmount());
}
