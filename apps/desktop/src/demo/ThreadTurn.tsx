import { ThreadFile } from "./ThreadFile";
import { PreviewResults } from "./ForgePreview";
import { handoff } from "./handoff";
import { useEffect, useState, type ComponentType, type ReactNode } from "react";
import { Brain, Files, GitBranch, Globe, MessageSquare, SquareTerminal } from "lucide-react";
import type { ThreadMessageProps } from "./ThreadMessage";
import type { PreviewTurnProps } from "@/components/WorkspacePreview";
import { useChatSession } from "@/hooks/useChatSession";
import { useStreamingBlock } from "@/hooks/useStreamingBlock";
import { elapsedWords } from "@/lib/format";
import { isToolGroup, rendersRow, turnStartedAt, type WorkItem } from "@/lib/transcript";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { ThreadActivity } from "@/components/workspace/ThreadActivity";
import "@/components/workspace/threads.css";

const eventOf = (item: WorkItem) => isToolGroup(item) ? item.calls[0] : item;
const icons = {
  file_read: Files, file_edit: GitBranch, shell: SquareTerminal, search: SquareTerminal,
  web: Globe, other: MessageSquare, mcp: Globe, subagent_spawn: MessageSquare,
};
const duration = (ms: number) => elapsedWords(ms).replace(/m 0s$/, "m");
const actions = {
  file_read: "Reading files", file_edit: "Editing", shell: "Running command", search: "Searching",
  web: "Browsing", other: "Messaging", mcp: "Calling tool", subagent_spawn: "Creating subagents",
};

function Highlight({ text }: { text: string }) {
  return text.split(/([+-]\d+|Subagent \d+|[\w-]+\.mjs)/g).map((part, i) => i % 2 ?
    <span key={i} className={part[0] === "+" ? "text-[#57b65c]" : part[0] === "-" ? "text-[#eb6258]" : "text-[#82a9ff]"}>{part}</span> : part);
}

type WorkProps = Pick<PreviewTurnProps, "results" | "renderItem">;

function Activity({ item, results, renderItem, now, expanded }: WorkProps & { item: WorkItem; now: number; expanded: boolean }) {
  const [show, setShow] = useState(false);
  const { payload, ts } = eventOf(item);
  if (payload.type !== "tool_call_started" || (isToolGroup(item) && !payload.title)) {
    return expanded ? renderItem(item) : <div className="activity-line"><Files />{isToolGroup(item) ? item.name : "Thinking"}</div>;
  }
  const { callId, toolType, title } = payload;
  const result = results.get(callId);
  const thought = title === "Thought";
  const Icon = thought ? Brain : icons[toolType];
  const ms = result?.durationMs ?? now - Date.parse(ts);
  const input = payload.input as { command?: string; file_path?: string; description?: string };
  const detail = result?.text ?? input?.description;
  const target = input?.command ?? input?.file_path;
  const label = title ?? (target ? payload.name + " " + target : payload.name);
  const text = thought ? (result ? "Thought" : "Thinking") + (ms >= 1000 ? " for " + duration(ms) : "") :
    result ? label : actions[toolType];
  const line = <>
    <Icon />
    <span className={result ? "" : "thread-shine"}><Highlight text={text} /></span>
    {result && !thought && !result.isError && ms < 1000 && <span className="opacity-60">{(ms / 1000).toFixed(1)}s</span>}
  </>;
  if (!expanded) return <div className="activity-line">{line}</div>;
  return <>
    <button className="activity-line" aria-expanded={show} onClick={() => setShow(!show)}>{line}</button>
    {show && (title ? <div className="mb-2 ml-[22px] rounded-md bg-foreground/5 p-3 text-xs">{detail}</div> : renderItem(item))}
  </>;
}

function Work({ items, started, ended, results, renderItem }: WorkProps & {
  items: WorkItem[]; started: number; ended?: number;
}) {
  const { sessionId } = useChatSession();
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (ended != null) return;
    const tick = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(tick);
  }, [ended]);
  const live = ended == null;
  const visible = open ? items : live ? items.slice(-7) : [];
  const agents = items.reduce((n, i) => n + (isToolGroup(i) && i.agents ? i.calls.length : 0), 0);
  const first = items.length ? eventOf(items[0]).payload : null;
  const summary = agents ? (agents === 1 ? "Subagent finished, worked" : agents + " threads finished, worked")
    : items.length > 1 && first?.type === "tool_call_started" && !first.title ? items.length + " updates, worked" : "Worked";
  return <section className="thread-work">
    <button className="work-toggle" aria-expanded={open} disabled={!items.length} onClick={() => setOpen(!open)}>
      <span className={live ? "thread-shine" : ""}>{live ? "Working" : summary} for {duration((ended ?? now) - started)}</span>
      {live && <ThreadActivity sessionId={sessionId} />}
    </button>
    {visible.length > 0 && <div className={open ? "activity-history" : "activity-tail"}>
      {visible.map(item => <Activity expanded={open} key={eventOf(item).id} {...{ item, results, renderItem, now }} />)}
    </div>}
  </section>;
}

function CloudResults() {
  const [selected, setSelected] = useState<number>();
  const results = [
    { title: "Terminal", body: <pre className="font-mono">{"$ run-tests\n4 tests passed\n$ exit\nlogout"}</pre> },
    { title: "Previous Cloud conversations", body: <div className="grid gap-2">
      <p className="rounded bg-black/5 p-1">Before restarting the machine</p>
      <p><b>user</b> How many tests are in the suite?</p>
      <p><b>assistant</b> The suite has 8 tests.</p>
      <p><b>user</b> Run them again.</p>
      <p><b>assistant</b> All 8 tests passed.</p>
    </div> },
  ];
  return <div className="flex gap-1">
    {results.map(({ title, body }, i) => <button className="cloud-shot" key={title} onClick={() => setSelected(i)}>
      <span className="mb-2 block border-b border-black/10 pb-2 font-medium">{title}</span>{body}
    </button>)}
    {selected !== undefined && <Dialog open onOpenChange={open => !open && setSelected(undefined)}>
      <DialogContent aria-describedby={undefined}>
        <DialogTitle>{results[selected].title}</DialogTitle>
        <div className="rounded-md bg-[#eef3f9] p-5 text-sm text-zinc-800">{results[selected].body}</div>
      </DialogContent>
    </Dialog>}
  </div>;
}

export type PullActionComponent = ComponentType<{ sessionId: string; number: number }>;

export function ThreadTurn({ turn, prompt, results, renderItem, PullAction, Message, decision, children }: PreviewTurnProps & {
  decision: ReactNode;
  children?: ReactNode;
  PullAction: PullActionComponent; Message: ComponentType<ThreadMessageProps>;
}) {
  const { sessionId } = useChatSession();
  const stream = useStreamingBlock(turn.completed ? null : sessionId);
  const parts: ReactNode[] = [];
  let started = Date.parse(turnStartedAt(turn) ?? "") || Date.now();
  let items: WorkItem[] = [];
  function flush(ended?: number) {
    if (items.length || ended == null) parts.push(<Work key={(ended == null ? "live-" : "done-") + parts.length} {...{ items, started, ended, results, renderItem }} />);
    items = [];
  }
  for (const item of turn.work) {
    if (!rendersRow(item)) continue;
    const { payload, ts } = eventOf(item);
    if (isToolGroup(item) ? !item.surface : payload.type === "tool_call_started" || payload.type === "reasoning" || payload.type === "task_list_updated") {
      if (isToolGroup(item) && payload.type === "tool_call_started" && payload.title) items.push(...item.calls);
      else items.push(item);
    } else {
      const time = Date.parse(ts);
      flush(time);
      parts.push(payload.type === "assistant_text"
        ? <Message key={eventOf(item).id} text={payload.text} ts={ts} /> : renderItem(item));
      started = time;
    }
  }
  const writing = stream?.type === "text";
  flush(turn.completed ? Date.parse(turn.completed.ts) : writing ? Date.now() : undefined);
  const opened = new Set<number>();
  let archive = false;
  let cloudResults = false;
  for (const { payload } of turn.work.flatMap(item => isToolGroup(item) ? item.calls : [item])) {
    if (payload.type !== "tool_call_started") continue;
    const result = results.get(payload.callId);
    const data = result?.structured;
    if (!result?.isError && data && typeof data === "object" && "file" in data && data.file === "archive") archive = true;
    if (!result?.isError && data && typeof data === "object" && "openedPull" in data && typeof data.openedPull === "number") {
      opened.add(data.openedPull);
    }
    if ((payload.input as { command?: string })?.command === "pnpm test cloud-stop") cloudResults = true;
  }
  return <div className="chat-turn thread-turn">
    {prompt}
    {parts}
    {writing && <Message text={stream.text} />}
    {cloudResults && <CloudResults />}
    {turn.completed && opened.size > 0 && decision}
    {sessionId && turn.completed && archive && <ThreadFile sessionId={sessionId} kind="archive" />}
    {sessionId && turn.completed && opened.has(handoff.number) && <>
      <PreviewResults />
      <ThreadFile sessionId={sessionId} kind="report" />
    </>}
    {sessionId && turn.completed && Array.from(opened, number => <PullAction key={number} sessionId={sessionId} number={number} />)}
    {turn.completed?.payload.type === "turn_completed" && turn.completed.payload.stopReason === "interrupted" &&
      <p className="text-muted-foreground">Stopped</p>}
    {children}
  </div>;
}
