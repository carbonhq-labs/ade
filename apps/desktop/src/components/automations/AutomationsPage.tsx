import { useCallback, useEffect, useRef, useState } from "react";
import { useCloudAccount } from "@/lib/workspaceCloud";
import { Dialog } from "@/components/ui/dialog";
import { AutomationBrowser, AutomationTab, useAutomationBrowser } from "./AutomationBrowser";
import { automationStatus, filterAutomations } from "./filters";
import { Mark } from "./TriggerMark";
import type { Template } from "./templates";
import { external, Schedules, SharedAutomations } from "@/components/cloud/SharedAutomations";
import { useEnabledAgents } from "@/hooks/useEnabledAgents";
import { ArrowUpRight, ChevronDown, ChevronRight, Pencil, Play } from "lucide-react";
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
  scheduleSummary,
  pausedNote,
  QUEUE_CAP,
  stamp,
  stances,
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
  viewsHost: HTMLDivElement | null;
  alignX: number;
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
  viewsHost, alignX,
  server,
  projects,
  scoped,
  onServer,
  onSession,
  prefill,
  onPrefillDone,
}: PageProps & { onServer: (id: string) => void }) {
  const remotes = useServers();
  const page = useRef<HTMLDivElement>(null);
  const browser = useAutomationBrowser("All automations");
  const { filters, sorted } = browser;
  const [template, setTemplate] = useState<Template>();
  const { w, overview, ready } = useCloudAccount();
  const connected = ready && w && overview && overview.compute !== false && !overview.demo && external(overview);
  const [inventory, setInventory] = useState<Inventory>();
  const [selected, setSelected] = useState<string | null>(null);
  const [editor, setEditor] = useState<Automation | "new" | null>(prefill ? "new" : null);
  useEffect(() => {
    if (prefill) { setTemplate(undefined); setEditor("new"); }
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
  const create = () => {
    setTemplate(undefined);
    setEditor("new");
  };
  if (editor)
    return (
      <AutomationEditor
        viewsHost={viewsHost}
        alignX={alignX}
        template={editor === "new" && template?.source === "Schedule" ? template : undefined}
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
          browser.setFilters({ view: "All automations", query: "" });
          browser.setSearch(false);
          setSelected(id);
          setEditor(null);
          onPrefillDone?.();
          void refresh();
        }}
      />
    );
  const options = attached.map((p) => ({ name: p.name, path: displayPath(p.path) }));
  const automations = inventory && filterAutomations(inventory.automations, filters, options, scoped);
  if (sorted) automations?.sort((a, b) => a.spec.name.localeCompare(b.spec.name));
  return (
    <>
      <AutomationTab {...{ viewsHost, alignX, page, create }} title="Automations" />
      <AutomationBrowser
        page={page}
        state={browser}
        projects={options}
        create={create}
        available={(t) =>
          t.source === "Schedule" || (!!connected && (t.source === "Webhook" || (t.source === "Slack" && !overview?.hosted)))
        }
        choose={(t) => {
          setTemplate(t);
          if (t.source === "Schedule") setEditor("new");
        }}
        actions={
          <>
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
          </>
        }
      >
        {(loadError || error) && (
          <p role="alert" className="mb-4 text-ui text-destructive">
            {error || loadError}
          </p>
        )}
        {!automations?.length && !loadError && (
          <p className="grid h-40 place-items-center text-muted-foreground">
            {!inventory
              ? "Loading automations…"
              : filters.view !== "All automations" || filters.query || filters.status || filters.source || filters.project
                ? "No automations match these filters"
                : "No automations yet"}
          </p>
        )}
        <div className="my-4 grid gap-0.5 empty:hidden">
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
              <section key={a.id} className="min-w-0">
                <button type="button" className="auto-row" aria-expanded={open} onClick={() => setSelected(open ? null : a.id)}>
                  <Chevron />
                  <Mark source={board ? "Board" : "Schedule"} />
                  <strong>{spec.name}</strong>
                  <span className="truncate">
                    {project} · {next}
                    {!board && a.enabled && a.nextRun && " · " + schedule.timezone}
                  </span>
                  <span className="ml-auto">
                    <ResultLabel run={runs[0]} />
                  </span>
                  <span className="auto-badge">{automationStatus(a)}</span>
                </button>
                {open && (
                  <div className="auto-surface mx-2 mb-2 grid gap-3 p-4">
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
                        <p className="mt-2 text-ui text-muted-foreground">{scheduleSummary(schedule)}</p>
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
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  disabled={busy}
                                  onClick={() => void action("board_retry_task", run.id)}
                                >
                                  Retry task
                                </Button>
                              )}
                              {run.sessionId && (
                                <Button size="sm" variant="ghost" onClick={() => onSession(run.sessionId!, server)}>
                                  Open thread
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
      </AutomationBrowser>
      {connected &&
        w &&
        overview &&
        template &&
        (template.source === "Webhook" || (template.source === "Slack" && !overview.hosted)) && (
          <Dialog
            open
            onOpenChange={(open) => {
              if (!open) setTemplate(undefined);
            }}
          >
            <Schedules
              key={w.id}
              w={w}
              overview={overview}
              copy={{
                name: template.name,
                prompt: template.prompt,
                initialTrigger: { type: template.source === "Webhook" ? "webhook" : "slack" },
              }}
            />
          </Dialog>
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
              This removes the {deleting?.spec.board ? "trigger" : "schedule"} and its history. You can still open its sessions from
              Home.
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
    </>
  );
}
