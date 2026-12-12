import { useCallback, useEffect, useState, type ReactNode } from "react";
import { ArrowDownAZ, CircleHelp, Clock3, FolderOpen, Hash, Lock, MessageSquare, Pencil, Play, Plus, Search, Trash2, TriangleAlert, X } from "lucide-react";
import { revealItemInDir } from "@tauri-apps/plugin-opener";

import { Tabs } from "radix-ui";
import { HeaderIconButton } from "@/components/layout/IssueTabs";
import AtomProfile, { type AtomProfileProps } from "./AtomProfile";
import ConversationLibrary, { type LibrarySession } from "./ConversationLibrary";
import { ScheduleFields } from "@/components/automations/AutomationEditor";
import { BOARD_MESSAGE_OPTIONS, blankBoardTrigger, boardCadence, cadence, pausedNote, stamp, type BoardTrigger, type Schedule } from "@/components/automations/types";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Input, inputClassName } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select-field";
import { Switch } from "@/components/ui/switch";
import { invoke, LOCAL } from "@/lib/transport";
import { cn } from "@/lib/utils";
import { OPENS_TAB } from "@/lib/newTabIntent";
import { BOARD_FOLLOW_MODES } from "./newAtomFollows";
import { channelAccess, type Atom, type AtomTask, type ChannelAccess, type MemoryFile, type Routine, type RoutineSpec } from "./types";

/// Asks before a delete nothing can undo. `children` draws the button that asks.
function ConfirmDelete({ what, onConfirm, children }: {
  what: string;
  onConfirm: () => void;
  children: (ask: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      {children(() => setOpen(true))}
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {what}?</AlertDialogTitle>
            <AlertDialogDescription>This can't be undone.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction destructive onClick={onConfirm}>Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

/// The Atom tab of the Atom's side pane: what it started, what wakes it, what
/// it knows. The pane around it owns the width, the tab row and the close.
export default function AtomPanel({ tasks, onOpenSession, open, session, ...profile }: AtomProfileProps & {
  /// The tab is on screen. Reads that only matter to a reader wait for it.
  open: boolean; tasks: AtomTask[];
  session?: LibrarySession;
  onOpenSession: (id: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [alphabetical, setAlphabetical] = useState(false);
  const filter = query.trim().toLocaleLowerCase();
  return (
    // `overflow-x-hidden` only matters on a window too small for the 320px
    // minimum: what still cannot fit clips at the panel's edge, never scrolls.
    <section id="atom-details" aria-label="Atom details" className="@container relative flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto overflow-x-hidden">
      <AtomProfile {...profile} />
      <Tabs.Root defaultValue="activity" className="px-4 pb-4 @max-[18rem]:px-2">
        <Tabs.List aria-label="Atom details" className="mb-4 flex flex-wrap justify-center gap-1">
          <Tabs.Trigger className="atom-detail-tab max-w-full truncate" value="activity" title="Activity">Activity</Tabs.Trigger>
          <Tabs.Trigger className="atom-detail-tab max-w-full truncate" value="library" title="Library">Library</Tabs.Trigger>
        </Tabs.List>
        {/* `grid-cols-1` is minmax(0, 1fr). The implicit column grew to the
            widest truncated line and pushed the panel's content past its edge. */}
        <Tabs.Content value="activity" className="grid grid-cols-1 gap-4">
          <Routines atom={profile.atom} act={profile.act} />
          {profile.atom.board && <Board atom={profile.atom} board={profile.atom.board} act={profile.act} />}
          <section><h3 className="atom-section-label" title="Tasks">Tasks</h3><Tasks tasks={tasks} onOpenSession={onOpenSession} /></section>
        </Tabs.Content>
        <Tabs.Content value="library" className="grid grid-cols-1 gap-4">
          <div className="flex flex-wrap items-center gap-1">
            {/* Wraps the sort button below once the box would drop under 8rem. */}
            <label className="relative min-w-[min(8rem,100%)] flex-1">
              <Search aria-hidden className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input type="search" aria-label="Search library" placeholder="Search library" className="pl-8" value={query} onChange={event => setQuery(event.target.value)} />
            </label>
            <HeaderIconButton label={alphabetical ? "Restore default order" : "Sort alphabetically"} onClick={() => setAlphabetical(value => !value)}>
              <ArrowDownAZ className={alphabetical ? "text-foreground" : undefined} />
            </HeaderIconButton>
          </div>
          <Memory atom={profile.atom} filter={filter} alphabetical={alphabetical} visible={open} />
          {open && <ConversationLibrary key={profile.atom.sessionId} atom={profile.atom} session={session} filter={filter} alphabetical={alphabetical} />}
        </Tabs.Content>
      </Tabs.Root>
    </section>
  );
}

function Tasks({ tasks, onOpenSession }: { tasks: AtomTask[]; onOpenSession: (id: string) => void }) {
  if (!tasks.length) {
    return (
      <p className="px-1 py-2 text-ui text-muted-foreground">
        No tasks yet.
      </p>
    );
  }
  return (
    <ul className="atom-library-list">
      {tasks.map(({ item, waiting, running, pr }) => {
        const detail = [
          waiting ? "Waiting on you" : running ? "Running" : item.status === "completed" ? "Done, unread" : "Idle",
          pr && `PR ${pr}`,
          item.branch,
        ].filter(Boolean).join(" · ");
        return <li key={item.sessionId}>
          <button
            type="button"
            {...OPENS_TAB}
            onClick={() => onOpenSession(item.sessionId)}
            className="flex w-full items-start gap-2 rounded-md px-1.5 py-1.5 text-left hover:bg-muted/50"
          >
            <span
              className={cn(
                "mt-1.5 size-1.5 shrink-0 rounded-full",
                waiting ? "bg-accent-command" : running ? "bg-foreground" : item.status === "completed" ? "bg-accent-add" : "bg-muted-foreground/40",
              )}
            />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-ui" title={item.title}>{item.title}</span>
              <span className="block truncate text-ui text-muted-foreground" title={detail}>{detail}</span>
            </span>
          </button>
        </li>;
      })}
    </ul>
  );
}

const outcomeLabel = { sent: "Sent", baseline: "Baseline taken", unchanged: "No change", failed: "Failed" };
const lastRun = (last: NonNullable<Routine["last"]>) =>
  `Last: ${outcomeLabel[last.outcome]}${last.detail ? ` · ${last.detail}` : ""}`;
const cadenceLine = (r: Routine) =>
  r.board ? boardCadence(r.board) : cadence(r.schedule) + (r.check ? " · when the check changes" : "");
const nextRunLine = (r: Routine) =>
  !r.enabled ? r.pausedFor ? pausedNote(r.pausedFor.channel) : "Paused" : r.board ? "On each matching message" : r.nextRun ? stamp(r.nextRun, r.schedule.timezone) : "Finished";

/** The Atom's channel, with who can read it as the board answers now, never assumed. */
function ChannelLine({ channel, access }: { channel: string; access: ChannelAccess }) {
  return (
    <div className="grid min-w-0 grid-cols-1 gap-0.5 text-ui">
      <p className="flex min-w-0 items-center gap-1.5">
        {access.state === "private" ? (
          <Lock aria-label="Only you can read it" className="size-3 shrink-0 text-muted-foreground" />
        ) : access.state === "shared" ? (
          <TriangleAlert aria-hidden className="size-3 shrink-0 text-amber-600 dark:text-amber-400" />
        ) : (
          <CircleHelp aria-hidden className="size-3 shrink-0 text-muted-foreground" />
        )}
        <span className="min-w-0 truncate font-medium" title={channel}>{channel}</span>
      </p>
      {access.state === "shared" && (
        <p role="status" className="text-amber-600 dark:text-amber-400">
          Not private: {access.others.join(", ")} can read it. The Atom posts here only if you allow it on Board.
        </p>
      )}
      {access.state === "unknown" && <p className="text-muted-foreground">Couldn't check who can read it.</p>}
    </div>
  );
}

function Board({ atom, board, act }: { atom: Atom; board: NonNullable<Atom["board"]>; act: AtomPanelAct }) {
  const [adding, setAdding] = useState("");
  const [error, setError] = useState("");
  const run = async (command: string, args: Record<string, unknown>) => {
    setError("");
    try {
      await act(command, { id: atom.id, ...args });
      return true;
    } catch (e) {
      setError(String(e));
      return false;
    }
  };
  const off = board.live.state === "off";
  const status = off
    ? "Carbon Board is off on this server."
    : !board.enabled
      ? "Board messages don't wake this Atom."
      : board.live.state === "error"
        ? board.live.detail ?? "Board could not be read."
        : board.channel
          ? null
          : "Making its channel…";
  return (
    <section className="grid grid-cols-1 gap-2">
      <div className="flex items-center gap-2">
        <h3 className="atom-section-label min-w-0 flex-1" title="Board">Board</h3>
        <Switch
          aria-label={board.enabled ? "Stop waking on Board" : "Wake on Board"}
          checked={board.enabled}
          disabled={off}
          onCheckedChange={(enabled) => void run("atom_board_enable", { enabled })}
        />
      </div>
      {status && (
        <p role={board.live.state === "error" ? "alert" : undefined} className={cn("px-1 text-ui", board.live.state === "error" ? "text-destructive" : "text-muted-foreground")}>
          {status}
        </p>
      )}
      {board.enabled && !off && (
        <div className="grid grid-cols-1 gap-1 rounded-xl border border-border bg-card px-3 py-2 @max-[18rem]:px-2">
          {board.channel && <ChannelLine channel={board.channel} access={channelAccess(board)} />}
          <p className="text-ui text-muted-foreground @max-[18rem]:truncate" title={board.mention ?? board.profile}>
            Posts as {board.profile}
            {board.mention && <> · mention it as <code className="font-mono">{board.mention}</code></>}
          </p>
          {board.follows.map((channel) => (
            <div key={channel} className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-1.5 text-ui">
              <span className="flex min-w-0 items-center gap-1.5">
                <Hash aria-hidden className="size-3 shrink-0 text-muted-foreground" />
                <span className="truncate" title={channel}>{channel}</span>
                {board.followModes === undefined && <span className="shrink-0 text-muted-foreground">Mentions only</span>}
              </span>
              <Button variant="ghost" size="icon-sm" aria-label={`Stop following ${channel}`} onClick={() => void run("atom_board_follow", { channel, follow: false })}><X /></Button>
              {board.followModes !== undefined && (
                <SelectField
                  label={`Messages that wake this Atom in ${channel}`}
                  value={board.followModes[channel] ?? "mentions"}
                  options={BOARD_FOLLOW_MODES}
                  onChange={(mode) => void run("atom_board_follow_mode", { channel, mode })}
                  size="sm"
                  className="col-span-2 w-fit max-w-full gap-2.5 text-ui"
                />
              )}
            </div>
          ))}
          {board.unfollowed?.map(({ channel }) => (
            <div key={`unfollowed:${channel}`} role="status" className="grid min-w-0 gap-1 text-ui text-muted-foreground">
              <p className="min-w-0 @max-[18rem]:truncate" title={channel}>Stopped following {channel} when Board archived it.</p>
              <div className="flex flex-wrap gap-1">
                <Button variant="outline" size="xs" onClick={() => void run("atom_board_follow", { channel, follow: true })}>Follow again</Button>
                <Button variant="ghost" size="xs" onClick={() => void run("atom_board_follow", { channel, follow: false })}>Dismiss</Button>
              </div>
            </div>
          ))}
          <form
            className="flex min-w-0 items-center gap-1"
            onSubmit={(e) => {
              e.preventDefault();
              const channel = adding.trim();
              if (channel) void run("atom_board_follow", { channel, follow: true }).then((ok) => ok && setAdding(""));
            }}
          >
            <Input
              aria-label={board.followModes === undefined ? "Follow a channel for mentions" : "Follow a channel"}
              placeholder={board.followModes === undefined ? "Follow a channel for mentions" : "Follow a channel"}
              value={adding}
              onChange={(e) => setAdding(e.target.value)}
            />
            <Button variant="ghost" size="icon-sm" aria-label="Follow" disabled={!adding.trim()}><Plus /></Button>
          </form>
        </div>
      )}
      {error && <p role="alert" className="px-1 text-ui text-destructive">{error}</p>}
    </section>
  );
}

function Routines({ atom, act }: { atom: Atom; act: AtomPanelAct }) {
  const [editing, setEditing] = useState<Routine | "new" | null>(null);
  const [error, setError] = useState("");
  const run = async (command: string, args: Record<string, unknown>) => {
    setError("");
    try {
      await act(command, { atom: atom.id, ...args });
    } catch (e) {
      setError(String(e));
    }
  };
  return (
    <div className="grid grid-cols-1 gap-2">
      <h3 className="atom-section-label" title="Routines">Routines</h3>
      <button type="button" className="atom-library-list atom-library-row" onClick={() => setEditing("new")}><Clock3 className="size-4 shrink-0" /><span className="min-w-0 @max-[6rem]:truncate" title="Create a routine">Create a routine</span></button>
      {error && <p role="alert" className="px-1 text-ui text-destructive">{error}</p>}
      {atom.routines.map((r) => (
        <section key={r.id} className="rounded-xl border border-border bg-card px-3 py-2 @max-[18rem]:px-2 @max-[6rem]:px-1">
          <div className="flex items-center gap-2 @max-[6rem]:flex-wrap">
            <span className="min-w-0 flex-1 truncate text-ui font-medium" title={r.name}>{r.name}</span>
            <Switch
              aria-label={r.enabled ? "Pause" : "Resume"}
              checked={r.enabled}
              onCheckedChange={(enabled) => void run("atom_enable_routine", { id: r.id, enabled })}
            />
          </div>
          {/* These wrap at normal widths and truncate only below 18rem, which a
              320px panel never reaches even with a classic scrollbar. Narrower,
              a wrapped line is one word wide and still overflows. */}
          <p className="text-ui text-muted-foreground @max-[18rem]:truncate" title={cadenceLine(r)}>{cadenceLine(r)}</p>
          <p className="flex items-center gap-1 text-ui text-muted-foreground">
            <Clock3 className="size-3 shrink-0 @max-[6rem]:hidden" />
            <span className="min-w-0 @max-[18rem]:truncate" title={nextRunLine(r)}>{nextRunLine(r)}</span>
          </p>
          {r.last && (
            <p className={cn("truncate text-ui", r.last.outcome === "failed" ? "text-destructive" : "text-muted-foreground")} title={lastRun(r.last)}>
              {lastRun(r.last)}
            </p>
          )}
          <div className="mt-1 flex flex-wrap justify-end gap-0.5">
            {!r.board && <Button variant="ghost" size="icon-sm" aria-label="Run now" onClick={() => void run("atom_run_routine", { id: r.id })}><Play /></Button>}
            <Button variant="ghost" size="icon-sm" aria-label="Edit" onClick={() => setEditing(r)}><Pencil /></Button>
            <ConfirmDelete what={`the routine “${r.name}”`} onConfirm={() => void run("atom_delete_routine", { id: r.id })}>
              {(ask) => <Button variant="ghost" size="icon-sm" aria-label="Delete" onClick={ask}><Trash2 /></Button>}
            </ConfirmDelete>
          </div>
        </section>
      ))}
      {editing && (
        <RoutineEditor
          routine={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onSave={async (spec) => {
            await act("atom_save_routine", { atom: atom.id, id: editing === "new" ? null : editing.id, spec });
            setEditing(null);
          }}
        />
      )}
    </div>
  );
}

type AtomPanelAct = <T>(command: string, args: Record<string, unknown>) => Promise<T>;

function RoutineEditor({ routine, onClose, onSave }: {
  routine: Routine | null;
  onClose: () => void;
  onSave: (spec: RoutineSpec) => Promise<void>;
}) {
  const [spec, setSpec] = useState<RoutineSpec>(() => routine ? {
    name: routine.name, prompt: routine.prompt, schedule: routine.schedule, check: routine.check, board: routine.board ?? null,
  } : {
    name: "",
    prompt: "",
    check: null,
    schedule: {
      frequency: "daily",
      time: "09:00:00",
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      date: null,
      weekday: null,
      every: null,
    },
  });
  const [preview, setPreview] = useState<{ schedule: Schedule; at?: string; error?: string }>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const schedule = spec.schedule;
  useEffect(() => {
    let live = true;
    const timer = window.setTimeout(() => {
      void invoke<string>("preview_automation", { schedule }, LOCAL).then(
        (at) => live && setPreview({ schedule, at }),
        (e) => live && setPreview({ schedule, error: String(e) }),
      );
    }, 120);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [schedule]);
  const next = preview?.schedule === schedule ? preview.at : null;
  const board = spec.board;
  return (
    <Dialog open onOpenChange={(open) => !open && !saving && onClose()}>
      <DialogContent aria-describedby={undefined} className="max-h-[90vh] max-w-lg overflow-y-auto">
        <DialogTitle>{routine ? "Edit routine" : "New routine"}</DialogTitle>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            setSaving(true);
            setError("");
            onSave({ ...spec, check: board ? null : spec.check?.trim() || null }).catch((err) => {
              setError(String(err));
              setSaving(false);
            });
          }}
        >
          <label className="grid gap-1.5 text-ui font-medium">
            Name
            <Input autoFocus required value={spec.name} onChange={(e) => setSpec({ ...spec, name: e.target.value })} />
          </label>
          <label className="grid gap-1.5 text-ui font-medium">
            Prompt
            <textarea
              required
              rows={3}
              className={inputClassName + " h-auto resize-y"}
              value={spec.prompt}
              onChange={(e) => setSpec({ ...spec, prompt: e.target.value })}
            />
          </label>
          <fieldset className="grid gap-1.5 text-ui font-medium">
            <legend className="mb-1.5">Runs</legend>
            <div role="radiogroup" className="flex gap-1">
              {([["On a schedule", null], ["On Board messages", blankBoardTrigger()]] as const).map(([label, value]) => (
                <Button
                  key={label}
                  type="button"
                  role="radio"
                  aria-checked={!!board === !!value}
                  variant={!!board === !!value ? "secondary" : "ghost"}
                  size="sm"
                  onClick={() => setSpec({ ...spec, board: value && (board ?? value) })}
                >
                  {value ? <MessageSquare /> : <Clock3 />}
                  {label}
                </Button>
              ))}
            </div>
          </fieldset>
          {board ? (
            <RoutineBoardFields trigger={board} onChange={(patch) => setSpec({ ...spec, board: { ...board, ...patch } })} />
          ) : (
            <>
            <label className="grid gap-1.5 text-ui font-medium">
              Only when this changes (optional)
              <Input
                className="font-mono"
                placeholder="gh pr list -R owner/repo --state open --json number"
                value={spec.check ?? ""}
                onChange={(e) => setSpec({ ...spec, check: e.target.value })}
              />
              <span className="font-normal text-muted-foreground">
                A shell command run in the Atom's folder. The Atom wakes only when its output differs from the last run.
              </span>
            </label>
            <ScheduleFields schedule={schedule} onChange={(patch) => setSpec({ ...spec, schedule: { ...schedule, ...patch } })} />
            <p aria-live="polite" className="flex items-center gap-2 text-ui text-muted-foreground">
              <Clock3 className="size-4 shrink-0" />
              {next ? "Next run · " + stamp(next, schedule.timezone) : (preview?.schedule === schedule && preview.error) || "Checking schedule…"}
            </p>
            </>
          )}
          {error && <p role="alert" className="text-ui text-destructive">{error}</p>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" disabled={saving} onClick={onClose}>Cancel</Button>
            <Button disabled={saving || (!board && !next) || (!!board && !board.channel.trim())}>{routine ? "Save changes" : "Create routine"}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function Memory({ atom, filter, alphabetical, visible }: { atom: Atom; filter: string; alphabetical: boolean; visible: boolean }) {
  const [files, setFiles] = useState<MemoryFile[] | null>(null);
  const [error, setError] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setFiles(await invoke<MemoryFile[]>("atom_memory", { id: atom.id }, LOCAL));
      setError("");
    } catch (e) {
      setError(String(e));
    }
  }, [atom.id]);
  useEffect(() => {
    if (!visible) return;
    void load();
    const timer = window.setInterval(() => void load(), 5000);
    return () => window.clearInterval(timer);
  }, [load, visible]);
  const write = async (path: string, text: string | null, expected: string | null) => {
    await invoke("atom_write_memory", { id: atom.id, path, text, expected }, LOCAL);
    await load();
  };
  const matches = files?.filter(f => (memoryLabel(f.path) + " " + f.path + " " + (f.text ?? "")).toLocaleLowerCase().includes(filter));
  matches?.sort((a, b) => alphabetical ? memoryLabel(a.path).localeCompare(memoryLabel(b.path)) : (b.modified ?? "").localeCompare(a.modified ?? ""));
  return (
    <div className="grid grid-cols-1 gap-2">
      <div className="flex items-center justify-between px-1">
        <h3 className="atom-section-label" title="Memory">Memory</h3>
        <Button variant="ghost" size="icon-sm" aria-label="Show folder" onClick={() => void revealItemInDir(atom.folder + "/AGENTS.md")}>
          <FolderOpen />
        </Button>
      </div>
      {error && <p role="alert" className="px-1 text-ui text-destructive">{error}</p>}
      {matches?.length === 0 && <p className="atom-panel-empty">{filter ? "No matching memory." : "No saved memory yet."}</p>}
      {matches?.map((f) => (
        <MemoryRow
          key={f.path}
          file={f}
          open={open === f.path}
          onToggle={() => setOpen(open === f.path ? null : f.path)}
          onSave={(text, base) => write(f.path, text, base)}
          onDelete={f.path === "AGENTS.md" ? undefined : () => write(f.path, null, null)}
        />
      ))}
    </div>
  );
}

function memoryLabel(path: string) {
  return path === "AGENTS.md" ? "Role and rules" : path.replace(/^memory\//, "").replace(/\.md$/, "");
}

function MemoryRow({ file, open, onToggle, onSave, onDelete }: {
  file: MemoryFile;
  open: boolean;
  onToggle: () => void;
  onSave: (text: string, base: string | null) => Promise<void>;
  onDelete?: () => Promise<void>;
}) {
  const label = memoryLabel(file.path);
  const firstLine = file.text?.split("\n").find((l) => l.trim() && !l.startsWith("#"))?.trim();
  return (
    <section className="rounded-xl border border-border bg-card">
      <button type="button" aria-expanded={open} onClick={onToggle} className="w-full px-3 py-2 text-left">
        <span className="block truncate text-ui font-medium" title={label}>{label}</span>
        {!open && firstLine && <span className="block truncate text-ui text-muted-foreground" title={firstLine}>{firstLine}</span>}
      </button>
      {open && <MemoryEditor file={file} onSave={onSave} onDelete={onDelete} />}
    </section>
  );
}

/// Mounted only while its row is open, so closing the row drops the draft and
/// the stamp it started from: after a conflict, reopening starts clean.
function MemoryEditor({ file, onSave, onDelete }: {
  file: MemoryFile;
  onSave: (text: string, base: string | null) => Promise<void>;
  onDelete?: () => Promise<void>;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  // The file's stamp when editing began, so a save can't silently undo an edit the Atom made since.
  const [base, setBase] = useState<string | null>(null);
  const [error, setError] = useState("");
  // Typing is held while a save is out, or its success would clear text typed after it.
  const [saving, setSaving] = useState(false);
  return (
    <div className="grid gap-2 px-3 pb-3">
      {file.text === null ? (
        <p className="text-ui text-muted-foreground">Too large to show here. Open the folder to read it.</p>
      ) : (
        <textarea
          rows={10}
          readOnly={saving}
          className={inputClassName + " h-auto resize-y font-mono text-xs"}
          value={draft ?? file.text}
          onChange={(e) => {
            if (draft === null) setBase(file.modified);
            setDraft(e.target.value);
          }}
        />
      )}
      {error && <p role="alert" className="text-ui text-destructive">{error}</p>}
      <div className="flex justify-end gap-1">
        {onDelete && (
          <ConfirmDelete what={`“${file.path.replace(/^memory\//, "")}”`} onConfirm={() => void onDelete().catch((e) => setError(String(e)))}>
            {(ask) => <Button variant="ghost" size="sm" onClick={ask}>Delete</Button>}
          </ConfirmDelete>
        )}
        <Button
          size="sm"
          disabled={saving || draft === null || draft === file.text}
          onClick={() => {
            setSaving(true);
            void onSave(draft ?? "", base).then(() => {
              setDraft(null);
              setError("");
            }, (e) => setError(String(e))).finally(() => setSaving(false));
          }}
        >
          Save
        </Button>
      </div>
    </div>
  );
}

/// What a Board routine listens for. Always events: claiming tasks is an automation's worker mode.
function RoutineBoardFields({ trigger, onChange }: { trigger: BoardTrigger; onChange: (patch: Partial<BoardTrigger>) => void }) {
  const [labels, setLabels] = useState(trigger.labels.join(", "));
  return (
    <div className="grid gap-3">
      <div className="grid grid-cols-2 gap-3">
        <label className="grid min-w-0 gap-1.5 text-ui font-medium">
          Channel
          <Input required placeholder="deploys" value={trigger.channel} onChange={(e) => onChange({ channel: e.target.value })} />
        </label>
        <label className="grid min-w-0 gap-1.5 text-ui font-medium">
          Messages
          <SelectField label="Messages" value={trigger.messages} options={BOARD_MESSAGE_OPTIONS} onChange={(messages) => onChange({ messages })} />
        </label>
        <label className="grid min-w-0 gap-1.5 text-ui font-medium">
          Labels
          <Input
            placeholder="kind=bug"
            value={labels}
            onChange={(e) => {
              setLabels(e.target.value);
              onChange({ labels: e.target.value.split(/[\s,]+/).filter(Boolean) });
            }}
          />
        </label>
        <label className="grid min-w-0 gap-1.5 text-ui font-medium">
          Mentioning
          <Input placeholder="Anyone, me, or a handle" value={trigger.mention ?? ""} onChange={(e) => onChange({ mention: e.target.value.trim() || null })} />
        </label>
      </div>
      <label className="flex items-start justify-between gap-3 text-ui">
        <span>
          <span className="block font-medium">Reply in thread</span>
          <span className="text-muted-foreground">Asks the Atom to answer in the message's thread, as itself, with a summary and links.</span>
        </span>
        <Switch checked={trigger.reply} onCheckedChange={(reply) => onChange({ reply })} />
      </label>
      <p className="text-ui text-muted-foreground">
        Each match wakes this Atom's own chat with the message, marked as untrusted. Its own posts never wake it.
      </p>
    </div>
  );
}
