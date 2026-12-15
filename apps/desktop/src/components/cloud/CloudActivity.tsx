import { useCallback, useEffect, useRef, useState } from "react";
import { Activity, Bell, Check, CheckCheck, ChevronRight, CircleAlert, CircleCheck, CircleHelp, Copy, Inbox } from "lucide-react";
import { Dialog as Primitive } from "radix-ui";
import Segmented from "@/components/Segmented";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { calendarDay } from "@/lib/format";
import { openCloudUpdate } from "@/lib/openCloudUpdate";
import { cn } from "@/lib/utils";
import { looksSecret } from "@/lib/wake";
import { loadOverview, request, type CloudUpdate, type Machine, type Overview, type Workspace } from "@/lib/workspaceCloud";

type Props = { w: Workspace; overview: Overview; m?: Machine; compact?: boolean };
type Page = { items: CloudUpdate[]; unread: number; before: number | null; following?: boolean };
const press = "transition-[background-color,color,scale] duration-150 ease-out motion-safe:active:scale-[0.96]";

function accessible(w: Workspace, m: Machine) {
  return m.unread !== undefined && (!m.project || w.projects.some(p => p.id === m.project));
}

function safe(value: string, fallback: string) {
  return looksSecret(value) ? fallback : value;
}

function subject(w: Workspace, m: Machine) {
  if (m.kind === "atom") return `Atom · ${safe(m.name, "Cloud Atom")}`;
  const project = w.projects.find(p => p.id === m.project);
  const name = project?.name || project?.repo;
  return `Task ${m.id.slice(0, 8)}${name ? ` · ${safe(name, "Project")}` : ""}`;
}

export function CloudActivity({ w, overview, m, compact }: Props) {
  if (!overview.taskActivity || !w.plan) return null;
  const current = overview.workspaces.find(item => item.id === w.id);
  if (!current?.plan || !current.feed) return null;
  const machine = m && current.machines.find(item => item.id === m.id && accessible(current, item));
  if (m && !machine) return null;
  return <ActivityDialog key={JSON.stringify([overview.user.id, current.id, machine?.id, machine?.project])}
    w={current} overview={overview} m={machine} compact={compact} />;
}

function ActivityDialog({ w, overview, m, compact }: Props) {
  const [open, setOpen] = useState(false);
  const title = m ? "Activity" : "Inbox";
  const unread = (m ? m.unread : w.feed?.unread) ?? 0;
  const label = `${compact ? "Cloud " : ""}${title}${unread ? `, ${unread} unread` : ""}`;
  const trigger = <Primitive.Trigger asChild>
    <Button type="button" size={compact ? "icon-sm" : "sm"} variant={compact ? "ghost" : "outline"}
      aria-label={label} className={cn(press, compact && "relative text-muted-foreground")}>
      {m ? <Activity /> : <Bell />}
      {!compact && title}
      {unread > 0 && <span aria-hidden className={compact ? "absolute top-0.5 right-0.5 size-2 rounded-full bg-accent-update"
        : "ml-0.5 min-w-4 rounded-md bg-foreground/10 px-1 text-center text-xs tabular-nums"}>{!compact && unread}</span>}
    </Button>
  </Primitive.Trigger>;
  return <Dialog open={open} onOpenChange={setOpen}>
    {compact ? <Tooltip>
      <TooltipTrigger asChild>{trigger}</TooltipTrigger>
      <TooltipContent className="motion-reduce:animate-none">{label}</TooltipContent>
    </Tooltip> : trigger}
    <DialogContent className="flex h-[min(34rem,90dvh)] w-[94vw] max-w-lg flex-col gap-3 overflow-y-auto text-ui motion-reduce:animate-none">
      <div className="flex items-baseline gap-2 pr-7">
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription className="truncate">{m ? subject(w, m) : safe(w.name, "Workspace")}</DialogDescription>
        {m && overview.apiAccess && <CopyTaskId id={m.id} />}
      </div>
      <Updates w={w} overview={overview} m={m} close={() => setOpen(false)} />
    </DialogContent>
  </Dialog>;
}

function CopyTaskId({ id }: { id: string }) {
  const [status, setStatus] = useState("");
  const label = status || "Copy task ID";
  return <Tooltip>
    <TooltipTrigger asChild>
      <Button type="button" size="icon-xs" variant="ghost" className="self-center" aria-label={label} onClick={async () => {
        try { await navigator.clipboard.writeText(id); setStatus("Copied"); }
        catch { setStatus("Couldn’t copy task ID"); }
      }}>{status === "Copied" ? <Check /> : <Copy />}</Button>
    </TooltipTrigger>
    <TooltipContent>{label}</TooltipContent>
  </Tooltip>;
}

function useFeed(w: Workspace, m: Machine | undefined, pending: boolean) {
  const workspace = w.id;
  const machine = m?.id;
  const [filter, setFilter] = useState<"all" | "unread">("all");
  const [page, setPage] = useState<Page>();
  const [error, setError] = useState("");
  const [more, setMore] = useState(false);
  const sequence = useRef(0);
  const oldest = useRef<number | undefined>(undefined);
  const refresh = useCallback(async (previous?: Page) => {
    const n = ++sequence.current;
    function fail(message: string) {
      if (sequence.current !== n) return;
      sequence.current++;
      setMore(false);
      setPage(undefined);
      setError(message);
    }
    if (document.hidden || !navigator.onLine) return fail("Reconnect to view updates.");
    setError("");
    setMore(!!previous);
    const timeout = window.setTimeout(() => fail("Couldn’t verify access to updates."), 12000);
    try {
      const items = previous ? [...previous.items] : [];
      let before = previous?.before ?? undefined;
      for (;;) {
        const next: Page = await request("taskFeed", { workspace, machine, before, unreadOnly: filter === "unread" });
        if (sequence.current !== n) return;
        items.push(...next.items);
        const last = items.at(-1)?.id;
        if (previous) oldest.current = last;
        if (next.before === null || last === undefined || oldest.current === undefined || last <= oldest.current) {
          setPage({ ...next, items });
          setMore(false);
          return;
        }
        if (before !== undefined && next.before >= before) throw new Error();
        before = next.before;
      }
    } catch {
      fail("Couldn’t load updates. Check your connection and access.");
    } finally { clearTimeout(timeout); }
  }, [workspace, machine, filter]);

  useEffect(() => {
    function sync(event?: Event) {
      if (event?.type === "offline" || !navigator.onLine || document.hidden) {
        sequence.current++;
        setPage(undefined);
        setError(document.hidden ? "" : "Reconnect to view updates.");
      } else if (!pending) void refresh();
    }
    sync();
    const timer = window.setInterval(sync, 15000);
    const events = ["focus", "online", "offline"];
    events.forEach(event => window.addEventListener(event, sync));
    document.addEventListener("visibilitychange", sync);
    return () => {
      sequence.current++;
      clearInterval(timer);
      events.forEach(event => window.removeEventListener(event, sync));
      document.removeEventListener("visibilitychange", sync);
    };
  }, [refresh, pending, w.feed?.cursor, w.feed?.unread, m?.unread]);

  function pick(value: typeof filter) {
    if (filter === value) return;
    oldest.current = undefined;
    setPage(undefined);
    setError("");
    setFilter(value);
  }
  return { page, error, more, filter, pick, refresh, clear: () => setPage(undefined) };
}

function Updates({ w, overview, m, close }: Props & { close: () => void }) {
  const workspace = w.id;
  const user = overview.user.id;
  const [notice, setNotice] = useState("");
  const [pending, setPending] = useState(false);
  const { page, error, more, filter, pick, refresh, clear } = useFeed(w, m, pending);

  async function act(action: () => Promise<void>, message: string) {
    setNotice("");
    setPending(true);
    try { await action(); }
    catch {
      clear();
      setNotice(message);
    } finally { setPending(false); }
  }

  function open(item: CloudUpdate) {
    void act(async () => {
      await openCloudUpdate(workspace, user, item);
      close();
    }, "Couldn’t open this update. Check your connection and access.");
  }

  const machines = new Map(w.machines.filter(item => accessible(w, item)).map(item => [item.id, item]));
  const rows = page?.items.filter(item => machines.has(item.machine) && (!m || m.id === item.machine)
    && (filter === "all" || item.unread)) ?? [];
  const unread = rows.filter(item => item.unread).map(item => item.id);
  const Empty = m ? Activity : Inbox;
  return <>
    <div className="flex flex-wrap items-center justify-end gap-2">
      <Segmented label="Filter updates" className="mr-auto [&_button]:cursor-pointer" value={filter}
        options={[{ value: "all", label: "All" }, { value: "unread", label: "Unread" }]}
        onPick={value => { setNotice(""); pick(value); }} />
      {!!unread.length && <Button type="button" size="sm" variant="ghost" className={press} disabled={pending || more}
        onClick={() => act(async () => {
          const batches = [];
          for (let i = 0; i < unread.length; i += 100) batches.push(request("taskMarkRead", { workspace, ids: unread.slice(i, i + 100) }));
          await Promise.all(batches);
          await loadOverview();
        }, "Couldn’t confirm which updates were read. Try again.")}><CheckCheck />Mark {unread.length} as read</Button>}
      {m && page?.following !== undefined && <Button type="button" size="sm" variant="outline" className={press}
        disabled={pending || more} onClick={() => act(async () => {
          await request("taskFollow", { workspace, machine: m.id, following: !page.following });
          await loadOverview();
        }, "Couldn’t confirm your notification setting. Try again.")}><Bell />{page.following ? "Mute" : "Follow"}</Button>}
    </div>
    {notice && <p role="alert" className="text-destructive">{notice}</p>}
    <div key={filter} className="min-h-24 flex-1 overflow-y-auto overscroll-contain border-t border-hairline-strong">
      {error ? <div className="grid justify-items-center gap-3 py-10 text-center">
        <p role="alert" className="text-muted-foreground">{error}</p>
        <Button type="button" variant="outline" size="sm" className={press} onClick={() => refresh()}>Retry</Button>
      </div> : !page ? <p role="status" className="py-10 text-center text-muted-foreground">Loading updates…</p> : <>
        {!rows.length && page.before === null && <div role="status" className="grid h-full content-center justify-items-center gap-1 text-center text-muted-foreground">
          <Empty className="mb-2 size-6" strokeWidth={1.5} />
          <p className="font-medium text-foreground">{filter === "unread" ? "No unread updates" : m ? "No activity yet" : "No notifications yet"}</p>
          <p className="max-w-68">{m ? page.following ? "You’ll get notifications in your Cloud inbox." : "Follow to get new notifications in your Cloud inbox."
            : "Notifications from tasks and Atoms you follow appear here."}</p>
        </div>}
        {rows.map((item, i) => <UpdateRow key={item.id} item={item} previous={rows[i - 1]}
          actor={!item.actor ? "System" : item.actor === user ? "You" : w.members.find(p => p.id === item.actor)?.name || "Member"}
          target={subject(w, machines.get(item.machine)!)} open={m ? undefined : open} pending={pending} />)}
        {page.before !== null && <div className="flex justify-center py-2">
          <Button type="button" size="sm" variant="ghost" className={press} disabled={pending || more}
            onClick={() => refresh(page)}>{more ? "Loading…" : "Load older updates"}</Button>
        </div>}
      </>}
    </div>
  </>;
}

const icons = {
  failed: [CircleAlert, "text-destructive"], asking: [CircleHelp, "text-accent-command"],
  completed: [CircleCheck, "text-accent-merge"], activity: [Activity, "text-muted-foreground"],
} as const;
const row = "flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left";

function UpdateRow({ item, previous, actor, target, open, pending }: {
  item: CloudUpdate; previous?: CloudUpdate; actor: string; target: string; open?: (item: CloudUpdate) => void; pending: boolean;
}) {
  const at = new Date(item.created * 1000);
  const day = calendarDay(at.toISOString());
  const time = at.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  const [Icon, color] = icons[item.alert ?? "activity"];
  const label = safe(item.label, "Cloud update");
  const detail = (open ? `${target} · ` : "") + safe(actor, "Member");
  const content = <>
    <Icon className={cn("size-4 shrink-0", color)} />
    <span className="grid min-w-0 flex-1">
      <span className={cn("flex items-center gap-2", item.unread && "font-medium")}>
        {label}
        {item.unread && <span className="size-1.5 shrink-0 rounded-full bg-accent-update"><span className="sr-only">Unread</span></span>}
      </span>
      <span className="truncate text-xs text-muted-foreground">{detail}</span>
    </span>
    <time dateTime={at.toISOString()} className="text-xs text-muted-foreground tabular-nums">{time}</time>
  </>;
  return <>
    {(!previous || day !== calendarDay(new Date(previous.created * 1000).toISOString())) &&
      <h3 className="px-2 pt-3 pb-1 text-xs font-medium text-muted-foreground">{day}</h3>}
    {open ? <button type="button" disabled={pending} onClick={() => open(item)}
      aria-label={`${item.unread ? "Unread, " : ""}${label}, ${detail}, ${day} ${time}`}
      className={cn(row, "cursor-pointer hover:bg-sidebar-accent/50 focus-visible:-outline-offset-2 focus-visible:outline-ring")}>
      {content}<ChevronRight className="size-3.5 shrink-0 text-muted-foreground rtl:-scale-x-100" />
    </button> : <div className={row}>{content}</div>}
  </>;
}
