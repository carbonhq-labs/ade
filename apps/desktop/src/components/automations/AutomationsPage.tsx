import { useCallback, useEffect, useRef, useState } from "react";
import { SharedAutomations } from "@/components/cloud/SharedAutomations";
import { useEnabledAgents } from "@/hooks/useEnabledAgents";
import { ArrowUpRight, CalendarClock, ChevronDown, ChevronRight, MessagesSquare, Pencil, Play, Plus } from "lucide-react";
import { QuickTimerOutline18 } from "@/components/icons/nucleo";
import { AGENT_NAMES } from "@/components/settings/agentConfig";
import { Button } from "@/components/ui/button";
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
import { openLink } from "@/lib/openLink";
import { honoursMode } from "@/lib/permission";
import { serverName, useServers } from "@/lib/servers";
import { displayPath, invoke, LOCAL, serverOfPath } from "@/lib/transport";
import type { Project } from "@/types/events";
import { SelectField } from "@/components/ui/select-field";
import AutomationEditor from "./AutomationEditor";
import {
  boardCadence,
  cadence,
  pausedNote,
  QUEUE_CAP,
  stamp,
  stances,
  weekdays,
  type Automation,
  type Inventory,
  type Prefill,
  type Run,
} from "./types";

const labels = {
  running: "Running",
  needs_approval: "Needs approval",
  succeeded: "Succeeded",
  failed: "Failed",
  skipped: "Skipped",
  interrupted: "Interrupted",
};
function ResultLabel({ run }: { run?: Run }) {
  if (!run) return <span className="text-muted-foreground">No runs yet</span>;
  return (
    <span
      className={
        run.status === "failed"
          ? "text-destructive"
          : run.status === "needs_approval"
            ? "text-amber-600 dark:text-amber-400"
            : ""
      }
    >
      {labels[run.status]}
    </span>
  );
}

/// What a Board automation is doing now, in a line.
function boardNow(a: Automation) {
  const board = a.spec.board!;
  const live = a.live;
  const queued = a.board?.queue.length ?? 0;
  const waiting = queued ? ` · ${queued} waiting` : "";
  if (!a.enabled) return a.pausedFor ? pausedNote(a.pausedFor.channel) : "Paused";
  switch (live?.state) {
    case "following":
      return `Listening on ${board.channel}${waiting}`;
    case "waiting":
      return `Waiting for tasks in ${board.channel}`;
    case "working":
      return "Working on a task";
    case "error":
      return `Board: ${live.detail ?? "not answering"}. Retrying.`;
    case "disconnected":
      return live.detail ?? "Board is not connected.";
    default:
      return `Starting${waiting}`;
  }
}

/// A run's Board message: who wrote it and where, with the way back to it.
function BoardSource({ run }: { run: Run }) {
  const b = run.board!;
  const web = /^https?:\/\//.test(b.link);
  return (
    <>
      <p className="text-muted-foreground">
        {b.task ? "Task" : "Message"} #{b.messageId} in {b.channel} · {b.author}
        {web && (
          <>
            {" · "}
            <button type="button" className="cursor-pointer underline" onClick={(e) => openLink(b.link, e)}>
              Open on Board
            </button>
          </>
        )}
      </p>
      {!web && b.link && <code className="block truncate text-muted-foreground">{b.link}</code>}
      {b.note && <p className="break-words text-muted-foreground">{b.note}</p>}
    </>
  );
}

type PageProps = {
  server: string;
  projects: Project[];
  scoped: boolean;
  onSession: (id: string, server: string) => void;
  /// "Automate this session": opens the editor filled in, on the session's machine.
  prefill?: (Prefill & { server: string }) | null;
  /// The prefilled editor closed, saved or not.
  onPrefillDone?: () => void;
};

export default function AutomationsPage(props: PageProps) {
  const [server, setServer] = useState(props.prefill?.server ?? props.server);
  const prefillServer = props.prefill?.server;
  useEffect(() => {
    if (prefillServer) setServer(prefillServer);
  }, [prefillServer]);
  return <AutomationList key={server} {...props} server={server} onServer={setServer} />;
}

function AutomationList({
  server,
  projects,
  scoped,
  onServer,
  onSession,
  prefill,
  onPrefillDone,
}: PageProps & { onServer: (id: string) => void }) {
  const remotes = useServers();
  const [inventory, setInventory] = useState<Inventory>();
  const [selected, setSelected] = useState<string | null>(null);
  const [editor, setEditor] = useState<Automation | "new" | null>(prefill ? "new" : null);
  useEffect(() => {
    if (prefill) setEditor("new");
  }, [prefill]);
  const [deleting, setDeleting] = useState<Automation | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [loadError, setLoadError] = useState("");
  const generation = useRef(0);
  const refresh = useCallback(async () => {
    const read = ++generation.current;
    try {
      const inventory = await invoke<Inventory>("list_automations", {}, server);
      if (generation.current === read) {
        setInventory(inventory);
        setLoadError("");
      }
    } catch (e) {
      if (generation.current === read) setLoadError(String(e));
    }
  }, [server]);
  useEffect(() => {
    let current = true;
    let timer: number;
    const poll = async () => {
      await refresh();
      if (current) timer = window.setTimeout(poll, 2500);
    };
    void poll();
    return () => {
      current = false;
      generation.current++;
      window.clearTimeout(timer);
    };
  }, [refresh]);
  async function action(command: string, id: string, extra?: Record<string, unknown>) {
    setBusy(true);
    setError("");
    try {
      await invoke(command, { id, ...extra }, server);
      await refresh();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  const agents = useEnabledAgents(server);
  const available = agents.filter((h) => honoursMode(h, "manual"));
  const attached = projects.filter((p) => serverOfPath(p.path) === server);
  const automations = inventory?.automations.filter(
    (a) => !scoped || attached.some((p) => displayPath(p.path) === a.spec.project),
  );
  return (
    <main aria-label="Automations" className="content-backdrop min-w-0 flex-1 overflow-y-auto">
      <div className="mx-auto max-w-4xl px-5 py-10 sm:px-10">
        <header className="mb-6 flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-xl font-semibold tracking-tight">Automations</h1>
          <div className="flex items-center gap-2">
            <SharedAutomations />
            {remotes.length > 0 && (
              <SelectField
                label="Machine"
                className="max-w-52"
                value={server}
                onChange={onServer}
                options={[
                  { value: LOCAL, label: serverName(LOCAL) },
                  ...remotes.map((s) => ({ value: s.id, label: s.name, disabled: s.status !== "connected" })),
                ]}
              />
            )}
            <Button size="sm" onClick={() => setEditor("new")}>
              <Plus />
              New automation
            </Button>
          </div>
        </header>
        <p className="mb-5 text-ui text-muted-foreground">
          You can close the window while the Carbon server is running. A sleeping or offline machine cannot run a
          schedule on time.
        </p>
        {(loadError || error) && (
          <p role="alert" className="mb-4 text-ui text-destructive">
            {error || loadError}
          </p>
        )}
        {!inventory && !loadError && <p className="text-ui text-muted-foreground">Loading automations…</p>}
        {automations?.length === 0 && (
          <div className="flex flex-col items-center gap-2 rounded-xl border border-border px-6 py-14 text-center">
            <CalendarClock className="mb-1 size-6 text-muted-foreground" />
            <h2 className="text-sm font-medium">No automations yet</h2>
            <p className="text-ui text-muted-foreground">
              Schedule a prompt, or start one from Board messages, in a fresh session in your project.
            </p>
          </div>
        )}
        <div className="grid gap-3">
          {automations?.map((a) => {
            const { spec } = a;
            const schedule = spec.schedule;
            const project = attached.find((p) => displayPath(p.path) === spec.project)?.name ?? spec.project;
            const runs = inventory!.runs.filter((r) => r.automationId === a.id).reverse();
            const active = runs.some((r) => r.status === "running" || r.status === "needs_approval");
            const open = selected === a.id;
            const Chevron = open ? ChevronDown : ChevronRight;
            const board = spec.board;
            const overflow = a.board?.overflow ?? 0;
            const next = board
              ? boardNow(a)
              : !a.enabled
              ? "Paused"
              : a.nextRun
                ? "Next · " + stamp(a.nextRun, schedule.timezone)
                : "Schedule finished";
            return (
              <section key={a.id} className="overflow-hidden rounded-xl border border-border bg-card">
                <button
                  type="button"
                  className="flex w-full cursor-pointer items-center gap-3 px-4 py-3 text-left hover:bg-muted/40"
                  aria-expanded={open}
                  onClick={() => setSelected(open ? null : a.id)}
                >
                  {board ? (
                    <MessagesSquare className="size-4 shrink-0 text-muted-foreground" />
                  ) : (
                    <QuickTimerOutline18 className="size-4 shrink-0 text-muted-foreground" />
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{spec.name}</span>
                    <span className="block text-ui text-muted-foreground">
                      {next}
                      {!board && a.enabled && a.nextRun && " · " + schedule.timezone}
                    </span>
                    {!open && runs[0]?.detail && (
                      <span className="block truncate text-ui text-muted-foreground">{runs[0].detail}</span>
                    )}
                  </span>
                  <span className="text-ui">
                    <ResultLabel run={runs[0]} />
                  </span>
                  <Chevron className="size-4 text-muted-foreground" />
                </button>
                {open && (
                  <div className="grid gap-4 border-t border-border px-4 py-4">
                    <div>
                      <p className="mb-1 text-ui text-muted-foreground">
                        {project} · {AGENT_NAMES[spec.harness]}
                        {spec.model && " · " + spec.model}
                        {spec.stance !== "manual" && " · " + (stances.find((s) => s.id === spec.stance)?.label ?? spec.stance)}
                      </p>
                      <p className="whitespace-pre-wrap break-words text-sm">{spec.prompt}</p>
                      {board ? (
                        <p className="mt-2 text-ui text-muted-foreground">
                          {boardCadence(board)}
                          {board.reply && " · replies in the thread"}
                        </p>
                      ) : (
                        <p className="mt-2 text-ui text-muted-foreground">
                          {cadence(schedule)}
                          {schedule.frequency === "weekly" && " · " + weekdays[schedule.weekday ?? 0]}
                          {schedule.date && " · " + schedule.date}
                          {schedule.frequency !== "interval" && " · " + schedule.time.slice(0, 5)} · {schedule.timezone}
                        </p>
                      )}
                      {overflow > 0 && (
                        <p role="status" className="mt-2 text-ui text-amber-600 dark:text-amber-400">
                          {overflow} {overflow === 1 ? "message was" : "messages were"} dropped while {QUEUE_CAP} waited
                          {a.board?.overflowAt && ", the last " + stamp(a.board.overflowAt, schedule.timezone)}.
                        </p>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {!board && server === LOCAL && <SharedAutomations copy={spec} />}
                      {!board && (
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={active || busy}
                          onClick={() => void action("run_automation", a.id)}
                        >
                          <Play />
                          Run now
                        </Button>
                      )}
                      <Button size="sm" variant="outline" onClick={() => setEditor(a)}>
                        <Pencil />
                        Edit
                      </Button>
                      {(a.nextRun || !a.enabled || board) && (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busy}
                          onClick={() => void action("enable_automation", a.id, { enabled: !a.enabled })}
                        >
                          {a.enabled ? "Pause" : "Resume"}
                        </Button>
                      )}
                      <Button size="sm" variant="ghost" disabled={busy} onClick={() => setDeleting(a)}>
                        Delete
                      </Button>
                    </div>
                    <div className="border-t border-border pt-3">
                      <h3 className="mb-1 text-ui font-medium">Run history</h3>
                      {!runs.length && <p className="text-ui text-muted-foreground">Runs will appear here.</p>}
                      <ul className="divide-y divide-border">
                        {runs.map((run) => (
                          <li key={run.id} className="flex items-center justify-between gap-3 py-2 text-ui">
                            <div className="min-w-0">
                              <ResultLabel run={run} />
                              <p className="text-muted-foreground">
                                {run.board ? "Board" : run.scheduledFor ? "Scheduled" : "Manual"} ·{" "}
                                {stamp(run.scheduledFor ?? run.at, schedule.timezone)}
                              </p>
                              {run.board && <BoardSource run={run} />}
                              {run.detail && <p className="break-words text-muted-foreground">{run.detail}</p>}
                            </div>
                            <div className="flex shrink-0 items-center gap-1">
                              {run.board?.held && (
                                <Button size="sm" variant="ghost" disabled={busy} onClick={() => void action("board_retry_task", run.id)}>
                                  Retry task
                                </Button>
                              )}
                              {run.sessionId && (
                                <Button size="sm" variant="ghost" onClick={() => onSession(run.sessionId!, server)}>
                                  Open session
                                  <ArrowUpRight />
                                </Button>
                              )}
                            </div>
                          </li>
                        ))}
                      </ul>
                    </div>
                  </div>
                )}
              </section>
            );
          })}
        </div>
      </div>
      {editor && (
        <AutomationEditor
          automation={editor === "new" ? null : editor}
          prefill={editor === "new" ? prefill : null}
          server={server}
          projects={attached}
          agents={available}
          onClose={() => {
            setEditor(null);
            onPrefillDone?.();
          }}
          onSaved={(id) => {
            setSelected(id);
            setEditor(null);
            onPrefillDone?.();
            void refresh();
          }}
        />
      )}
      <AlertDialog
        open={!!deleting}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {deleting?.spec.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              This removes the {deleting?.spec.board ? "trigger" : "schedule"} and its history. You can still open its
              sessions from Home.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              destructive
              onClick={() => {
                if (deleting) void action("delete_automation", deleting.id);
              }}
            >
              Delete automation
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </main>
  );
}
