import type { ReactNode } from "react";
import { Inbox, Folder, MessageCircle } from "lucide-react";
import { useBoardOwner } from "@/components/board/BoardOwner";
import ProfileAvatar from "@/components/profile/ProfileAvatar";
import AtomAvatar from "@/components/atoms/AtomAvatar";
import type { Atom } from "@/components/atoms/types";
import PrStateIcon from "@/components/PrStateIcon";
import { RowAge } from "@/components/sidebar/ThreadContent";
import { modCaps, registryHolder, useMods } from "@/lib/digitChords";
import { organization } from "@/lib/taskOptions";
import { readUserProfile } from "@/lib/userProfile";
import { basename } from "@/lib/format";
import type { PrMark, Project, SessionIndexItem as Thread } from "@/types/events";
import { ThreadActivity } from "./ThreadActivity";

export function OwnerAvatar() {
  const owner = useBoardOwner() ?? readUserProfile();
  return <ProfileAvatar name={owner?.name ?? ""} avatar={owner?.avatar ?? null}
    label={owner?.name || "You"} size={16} className="managed-user rounded-[5px] font-normal" />;
}

function PreviewList<T>({ title, items, children }: {
  title: string; items: T[]; children: (item: T) => ReactNode;
}) {
  if (!items.length) return null;
  return <section className="mt-2.5">
    <h4 className="mb-1 text-[11px]">{title}</h4>
    {items.slice(0, 3).map(children)}
    {items.length > 3 && <div className="mt-1 text-[11px]">{items.length - 3} more</div>}
  </section>;
}

type CardPull = { key?: string } & Pick<PrMark, "number" | "checksState" | "state" | "isDraft" | "title" | "author" | "avatarUrl" | "additions" | "deletions">;

export function SessionCard({ thread, atom, project, model, code, machine, jumpSlot, pulls, agents, children, busy }: {
  thread?: Thread;
  atom?: Atom;
  project?: Project;
  model: ReactNode;
  code?: string | null;
  machine: { icon: ReactNode; name: string };
  jumpSlot?: number;
  pulls: CardPull[];
  agents: { id: string; title: string; number: number; ts: string }[];
  children: Thread[];
  busy: (thread: Thread) => boolean;
}) {
  const mods = useMods("session.jump");
  const sessionId = thread?.sessionId ?? atom?.sessionId;
  if (!sessionId) return null;
  const working = thread && busy(thread);
  const labels = organization()[sessionId];
  return <div className="managed-preview scrollbar-overlay grid w-96 max-w-[calc(100vw-2rem)] grid-cols-1 gap-1 overflow-y-auto rounded-2xl border bg-popover px-4 py-3 text-xs leading-4 shadow-lg">
    <div className="flex items-center gap-1.5">
      <OwnerAvatar />
      {atom ? <AtomAvatar look={atom.look} size={16} presence={working ? "working" : "idle"} railIcon />
        : working && <ThreadActivity sessionId={sessionId} label="Working" />}
      {code}
      {jumpSlot !== undefined && !registryHolder(mods, jumpSlot) &&
        <kbd className="ml-auto rounded bg-foreground/10 px-1 font-sans text-muted-foreground">{modCaps(mods).join("")}{(jumpSlot + 1) % 10}</kbd>}
    </div>
    <div className="managed-title text-ui leading-5 wrap-anywhere">{atom?.name ?? thread?.title}</div>
    {atom?.role && <div className="text-muted-foreground wrap-anywhere">{atom.role}</div>}
    {thread && <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <span className="inline-flex min-w-0 items-center gap-1"><Inbox className="size-3 shrink-0" />
        <span className="truncate">{project?.name || basename(thread.projectPath)}</span></span>
      <span className="inline-flex items-center gap-1">{machine.icon}{machine.name}</span>
      {model}
    </div>}
    {labels && (labels.folders.length > 0 || labels.tags.length > 0) && <div className="flex flex-wrap gap-2 wrap-anywhere">
      {labels.folders.map(name => <span key={name} className="flex items-center gap-1"><Folder className="size-3" />{name}</span>)}
      {labels.tags.map(name => <span key={"tag-" + name}>#{name}</span>)}
    </div>}
    <PreviewList title="Pull requests" items={pulls}>
      {pr => <div key={pr.key ?? pr.number} className="flex h-[26px] items-center gap-2">
        <span className="managed-number inline-flex shrink-0 items-center"><PrStateIcon pr={pr} className="size-3" />#{pr.number}</span>
        <span className="managed-title thread-fade min-w-0 flex-1 text-ui leading-5">{pr.title}</span>
        {pr.additions != null && pr.deletions != null && <span className="flex gap-1 tabular-nums"><span className="text-accent-add">+{pr.additions}</span>
          <span className="text-destructive">−{pr.deletions}</span></span>}
        {pr.author && <ProfileAvatar name={pr.author} avatar={pr.avatarUrl ?? null} size={16} label={pr.author} />}
      </div>}
    </PreviewList>
    <PreviewList title="Threads" items={children}>
      {child => <div key={child.sessionId} className="flex h-7 items-center gap-2">
        <span className="grid size-4 shrink-0 place-items-center">
          {busy(child) ? <ThreadActivity sessionId={child.sessionId} label="Working" /> : <MessageCircle size={13} />}
        </span>
        <span className="managed-title thread-fade flex-1 text-ui leading-5">{child.title}</span>
      </div>}
    </PreviewList>
    <PreviewList title="Subagents" items={agents}>
      {agent => <div key={agent.id} className="mt-2 grid grid-cols-[16px_1fr] items-center gap-x-2">
        {machine.icon}
        <span className="managed-title thread-fade text-ui leading-5">{agent.title}</span>
        <div className="col-start-2 flex flex-wrap items-center gap-x-2">
          {model}
          <span>Subagent {agent.number}</span>
          <RowAge iso={agent.ts} />
        </div>
      </div>}
    </PreviewList>
  </div>;
}
