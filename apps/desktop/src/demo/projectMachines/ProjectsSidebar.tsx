import { useRef, useState } from "react";
import { CheckCheck, CircleDashed, Plus, Undo2 } from "lucide-react";
import { HoverCard } from "radix-ui";
import CrewAvatar from "@/components/CrewAvatar";
import Orb from "@/components/Orb";
import { crewAvatarState } from "@/lib/crewAvatars";
import { projectMark, sessionRows, type SessionListRow } from "@/lib/sessionGroups";
import { ScrollingTitle, SessionCard } from "@/components/sidebar/SessionHover";
import { useWarmHoverCard } from "@/hooks/useWarmHoverCard";
import { SidebarSearch, sidebarRow } from "@/components/layout/SidebarSearch";
import ShortcutKeys from "@/components/ShortcutKeys";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useDraft } from "@/hooks/useDraft";
import { useHotkey } from "@/hooks/useHotkey";
import { SidebarFrame } from "@/components/layout/AppShell";
import { useSidebarResize } from "@/components/ResizeHandle";
import ProjectRow from "@/components/sidebar/ProjectRow";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { relativeTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { type StudioControls, demoMachines, sessionItem, type Chat, type DemoProject, type Destination } from "./data";

type Props = StudioControls & {
  items: DemoProject[];
  recent: Chat[];
  session: string | null;
  current: string;
  destination: Destination;
  onResume: () => void;
  onSettle: (project: string) => void;
  expanded: string[];
  onToggle: (name: string) => void;
  onNew: (project: DemoProject) => void;
  onOpen: (chat: Chat) => void;
  onUpdate: (project: DemoProject) => void;
};

const views = { Drafts: CircleDashed, Settled: CheckCheck };

export default function ProjectsSidebar({
  items, recent, session, current, destination, expanded, onToggle, onNew, onOpen, onUpdate, onResume, onSettle, studio, wake,
}: Props) {
  const { style, handle } = useSidebarResize({ reserveChatSpace: true });
  const [editing, setEditing] = useState<DemoProject | null>(null);
  const [hidden, setHidden] = useState<string[]>([]);
  const [view, setView] = useState<"Projects" | "Drafts" | "Settled">("Projects");
  const [searchOpen, setSearchOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [foldedResults, setFoldedResults] = useState<string[]>([]);
  const input = useRef<HTMLInputElement>(null);
  const query = search.trim().toLowerCase();
  const matches = (text: string) => text.toLowerCase().includes(query);
  const rows = recent.filter((c) => !!c.settled === (view === "Settled")
    && [c.project, c.location.machine, ...c.messages].some(matches));
  const visible = items.filter((p) => !hidden.includes(p.name)
    && ((!query && view === "Projects") || rows.some((c) => c.project === p.name)));
  const ordered = [...visible.filter((p) => p.pinned), ...visible.filter((p) => !p.pinned)];

  function start(item: DemoProject) {
    setView("Projects");
    setSearch("");
    setSearchOpen(false);
    onNew(item);
  }

  const newTask = () => start(items.find((p) => p.name === current)!);
  useHotkey("session.new", newTask);
  useHotkey("search", () => {
    setSearchOpen(true);
    input.current?.select();
  });

  return (
    <SidebarFrame>
      <aside style={style} className="relative flex h-full shrink-0 flex-col max-sm:w-full!">
        <div className="max-sm:hidden">{handle}</div>
        <div className="flex flex-col gap-px px-2 pt-3">
          <Button size="sm" variant="ghost" className={sidebarRow} onClick={newTask}>
            <Plus />New Task
            <ShortcutKeys ids={["session.new"]} className="ml-auto" />
          </Button>
          <SidebarSearch open={searchOpen} onOpenChange={setSearchOpen} value={search}
            onChange={(value) => { setSearch(value); setFoldedResults([]); }} inputRef={input} label="Search tasks" />
        </div>
        <div className="mt-4 flex items-center justify-between py-1 pr-2 pl-3">
          <span className="text-ui text-muted-foreground">{view}</span>
          <div className="flex items-center gap-0.5">
            {(["Drafts", "Settled"] as const).map((target) => {
              const active = view === target;
              const Icon = active ? Undo2 : views[target];
              const label = active ? "Show active" : `Show ${target.toLowerCase()}`;
              return (
                <Tooltip key={target} delayDuration={700}>
                  <TooltipTrigger asChild>
                    <Button variant="ghost" size="icon-xs" aria-label={label}
                      onClick={() => setView(active ? "Projects" : target)}
                      className="text-muted-foreground hover:text-foreground">
                      <Icon />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="bottom">{label}</TooltipContent>
                </Tooltip>
              );
            })}
          </div>
        </div>
        <div className="scrollbar-overlay flex min-h-0 flex-1 flex-col gap-px overflow-y-auto px-2 pb-3">
          {view === "Drafts" ? (
            <DraftList destination={destination} search={search.trim()} onResume={onResume} />
          ) : !ordered.length ? (
            <p className="px-2 py-6 text-ui text-muted-foreground">
              {query ? `No tasks matching "${search.trim()}".` : view === "Settled" ? "Nothing settled yet." : "No projects."}
            </p>
          ) : ordered.map((item) => {
            const open = query ? !foldedResults.includes(item.name) : expanded.includes(item.name);
            const onTogglePin = () => onUpdate({ ...item, pinned: !item.pinned });
            const onEdit = () => setEditing(item);
            const chats = rows.filter((c) => c.project === item.name);
            const byId = new Map(chats.map((chat) => [chat.id, chat]));
            const sessions = sessionRows(chats.map(sessionItem));
            const asking = new Set(chats.filter((c) => c.activity === "asking").map((c) => c.id));
            return (
              <section key={item.name} data-project-row="" className="flex shrink-0 flex-col gap-px">
                <ProjectRow project={item} machines={demoMachines(item, { studio, wake })}
                  label={item.name} server={null} offline={null} open={open}
                  onToggle={() => {
                    if (!query) return onToggle(item.name);
                    setFoldedResults(open ? [...foldedResults, item.name] : foldedResults.filter((n) => n !== item.name));
                  }}
                  mark={projectMark(sessions, (s) => s.status, asking)} chats={chats.length}
                  actions={{
                    onNewChat: () => start(item),
                    onArchiveChats: view === "Projects" && chats.length && !query ? () => onSettle(item.name) : undefined,
                    onTogglePin, onEdit,
                    onRemove: () => setHidden([...hidden, item.name]),
                  }} />
                {open && <div className="flex flex-col gap-px pb-2">
                  {sessions.map((row) => (
                    <SessionRow key={row.item.sessionId} row={row} chat={byId.get(row.item.sessionId)!}
                      project={item} active={row.item.sessionId === session} onOpen={onOpen} />
                  ))}
                  {!chats.length && <p className="py-1 pl-8 text-ui text-muted-foreground">No chats yet</p>}
                </div>}
              </section>
            );
          })}
          {hidden.length > 0 && <Button variant="ghost" size="sm" onClick={() => setHidden([])}>Restore removed projects</Button>}
        </div>
      </aside>
      <Dialog open={editing !== null} onOpenChange={(open) => { if (!open) setEditing(null); }}>
        {editing && <DialogContent>
          <DialogTitle>Edit {editing.name}</DialogTitle>
          <DialogDescription>Set the folder for new tasks on each machine.</DialogDescription>
          <form className="grid gap-3 text-ui" onSubmit={(event) => {
            event.preventDefault();
            const fields = new FormData(event.currentTarget);
            const locations = editing.locations.map(({ machine }) => ({ machine, path: String(fields.get(machine)).trim() }));
            onUpdate({ ...editing, locations, path: locations[0].path });
            setEditing(null);
          }}>
            {editing.locations.map(({ machine, path }) => (
              <label key={machine}>{machine}<Input name={machine} defaultValue={path} required pattern=".*\S.*" /></label>
            ))}
            <Button type="submit">Save</Button>
          </form>
        </DialogContent>}
      </Dialog>
    </SidebarFrame>
  );
}

function SessionRow({ row, chat, project, active, onOpen }: {
  row: SessionListRow;
  chat: Chat;
  project: DemoProject;
  active: boolean;
  onOpen: Props["onOpen"];
}) {
  const card = useWarmHoverCard();
  const [hovered, setHovered] = useState(false);
  const { machine } = chat.location;
  const busy = chat.activity === "working";
  const asking = chat.activity === "asking";
  const unread = chat.activity === "completed";
  return (
    <HoverCard.Root open={card.open} onOpenChange={card.onOpenChange} openDelay={0} closeDelay={100}>
      <HoverCard.Trigger asChild onFocus={(event) => event.preventDefault()}>
        <button type="button" aria-current={active}
          className={cn(
            "relative flex h-7 w-full cursor-pointer items-center gap-1.5 rounded-md pr-1.5 text-left text-ui",
            row.depth ? "pl-6" : "pl-8",
            active ? "bg-sidebar-accent text-sidebar-accent-foreground"
              : "text-sidebar-foreground/80 hover:bg-sidebar-accent/50 data-[state=open]:bg-sidebar-accent/50",
          )}
          onPointerEnter={() => setHovered(true)}
          onPointerLeave={(event) => {
            setHovered(false);
            card.onTriggerLeave(event);
          }}
          onPointerDown={() => card.onOpenChange(false)}
          onClick={() => onOpen(chat)}>
          {(asking || unread) && (
            <span role="img" aria-label={asking ? "Waiting for you" : "Unread"}
              className={cn("absolute left-0 h-1.5 w-0.5 rounded-[1px]", asking ? "bg-accent-command" : "bg-accent-add")} />
          )}
          {row.opens && <span aria-hidden className="absolute top-1/2 -bottom-px left-4 w-px bg-sidebar-border" />}
          {row.depth > 0 && (
            <>
              <span aria-hidden className={cn("absolute top-0 left-4 w-px bg-sidebar-border", row.guides[0] ? "-bottom-px" : "h-1/2")} />
              <span aria-hidden className="absolute top-1/2 left-[17px] h-px w-1 bg-sidebar-border" />
            </>
          )}
          {chat.parent && <CrewAvatar sessionId={chat.id} size={20} state={crewAvatarState({ busy, asking, unread })} />}
          <ScrollingTitle title={chat.messages[0]} hovered={hovered} reserve={0} />
          <span className="shrink-0 text-xs text-muted-foreground">{machine}</span>
          <span className="flex w-6 shrink-0 justify-end text-xs text-muted-foreground">
            {busy ? <Orb state="working" label="Working" /> : relativeTime(chat.modified)}
          </span>
        </button>
      </HoverCard.Trigger>
      <HoverCard.Portal>
        <HoverCard.Content ref={card.cardRef} side="right" align="start" sideOffset={8} collisionPadding={12}
          className="z-50 w-max max-w-96 min-w-64 rounded-xl bg-popover text-popover-foreground shadow-md ring-1 ring-foreground/10 backdrop-blur-xl data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0">
          <SessionCard item={row.item} project={project} server={machine === "This Mac" ? null : machine} />
        </HoverCard.Content>
      </HoverCard.Portal>
    </HoverCard.Root>
  );
}

function DraftList({ destination, search, onResume }: Pick<Props, "destination" | "onResume"> & { search: string }) {
  const [text] = useDraft(null);
  const { project, location } = destination;
  if (!text.trim() || ![project, location.machine, text].some((s) => s.toLowerCase().includes(search.toLowerCase()))) {
    return <p className="px-2 py-6 text-ui text-muted-foreground">{search ? `No drafts matching "${search}".` : "No drafts yet."}</p>;
  }
  return (
    <>
      <span className="px-1.5 py-1 text-ui text-muted-foreground">{project}</span>
      <Button variant="ghost" size="sm" className={sidebarRow} onClick={onResume}>
        <span className="truncate">{text}</span>
        <span className="ml-auto text-xs text-muted-foreground">{location.machine}</span>
      </Button>
    </>
  );
}
