import { useEffect, useRef, useState, type ReactNode } from "react";
import { Clock3, LoaderCircle, MessagesSquare } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { Template } from "./templates";
import { Input, inputClassName } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select-field";
import { AGENT_NAMES } from "@/components/settings/agentConfig";
import { useAgentAvailability } from "@/hooks/useAgentAvailability";
import { displayPath, invoke } from "@/lib/transport";
import { EFFORT_LABELS } from "@/lib/model";
import { honoursMode } from "@/lib/permission";
import type { Effort, Harness, Model, Project } from "@/types/events";
import BoardFields, { useBoardChannel, type ChannelReaders } from "./BoardFields";
import TimezoneField from "./TimezoneField";
import {
  blankBoardTrigger,
  frequencies,
  MAX_INTERVAL,
  MIN_INTERVAL,
  stamp,
  stances,
  weekdays,
  type Automation,
  type Draft,
  type Prefill,
  type Schedule,
  type Spec,
} from "./types";

const scheduleKinds: Schedule["frequency"][] = ["once", "interval", "daily", "weekdays", "weekly"];
const scheduleOptions = scheduleKinds.map((value) => ({ value, label: frequencies[value] }));
const intervalOptions = [{ value: "minutes", label: "minutes" }, { value: "hours", label: "hours" }] as const;

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="grid min-w-0 gap-1.5 text-ui font-medium">
      {label}
      {children}
    </label>
  );
}

/// Stored in minutes; the unit is only how the reader types it.
function IntervalField({ minutes, onChange }: { minutes: number; onChange: (minutes: number) => void }) {
  const [unit, setUnit] = useState<"minutes" | "hours">(minutes % 60 ? "minutes" : "hours");
  const scale = unit === "hours" ? 60 : 1;
  const [text, setText] = useState(String(minutes / scale));
  const commit = (value: string, nextScale: number) => {
    const n = Math.round(Number(value) * nextScale);
    if (!value.trim() || !Number.isFinite(n)) return undefined;
    const clamped = Math.min(MAX_INTERVAL, Math.max(MIN_INTERVAL, n));
    onChange(clamped);
    return clamped;
  };
  return (
    <Field label="Every">
      <div className="flex gap-2">
        <Input
          type="number"
          required
          min={MIN_INTERVAL / scale}
          step={unit === "hours" ? "any" : 1}
          max={MAX_INTERVAL / scale}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            commit(e.target.value, scale);
          }}
          onBlur={() => setText(String(minutes / scale))}
        />
        <SelectField
          label="Interval unit"
          className="w-full"
          value={unit}
          options={intervalOptions}
          onChange={(next) => {
            const nextScale = next === "hours" ? 60 : 1;
            setUnit(next);
            const clamped = commit(text, nextScale);
            if (clamped !== undefined) setText(String(clamped / nextScale));
          }}
        />
      </div>
    </Field>
  );
}

/// The schedule half of the editor, shared with Atom routines.
export function ScheduleFields({ schedule, onChange: scheduleChange }: {
  schedule: Schedule;
  onChange: (patch: Partial<Schedule>) => void;
}) {
  return (
    <>
      <div className="grid grid-cols-2 gap-3 border-t border-border pt-4">
        <Field label="Schedule">
          <SelectField
            label="Schedule"
            value={schedule.frequency}
            options={scheduleOptions}
            onChange={(frequency) => {
              scheduleChange({
                frequency,
                date: frequency === "once" ? schedule.date : null,
                weekday: frequency === "weekly" ? (schedule.weekday ?? 0) : null,
                every: frequency === "interval" ? (schedule.every ?? 360) : null,
              });
            }}
          />
        </Field>
        {schedule.frequency === "interval" && (
          <IntervalField minutes={schedule.every ?? 360} onChange={(every) => scheduleChange({ every })} />
        )}
        <Field label={schedule.frequency === "interval" ? "Starting at" : "Time"}>
          <Input
            type="time"
            required
            value={schedule.time.slice(0, 5)}
            onChange={(e) => scheduleChange({ time: e.target.value && e.target.value + ":00" })}
          />
        </Field>
        {schedule.frequency === "once" && (
          <Field label="Date">
            <Input
              type="date"
              required
              value={schedule.date ?? ""}
              onChange={(e) => scheduleChange({ date: e.target.value || null })}
            />
          </Field>
        )}
        {schedule.frequency === "weekly" && (
          <Field label="Day">
            <SelectField
              label="Day"
              value={schedule.weekday ?? 0}
              options={weekdays.map((label, value) => ({ value, label }))}
              onChange={(weekday) => scheduleChange({ weekday })}
            />
          </Field>
        )}
        <Field label="Timezone">
          <TimezoneField value={schedule.timezone} onChange={(timezone) => scheduleChange({ timezone })} />
        </Field>
      </div>
    </>
  );
}

const defaultSchedule = (): Schedule => ({
  frequency: "daily",
  time: "09:00:00",
  timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  date: null,
  weekday: null,
  every: null,
});

/// Whether this trigger, as typed, can post where it listens without an opt-in still to give.
function postsUnchecked(spec: Spec, readers: ChannelReaders | undefined, allow: boolean) {
  const board = spec.board;
  if (!board || !(board.reply || board.mode === "worker")) return false;
  if (!readers) return true;
  return !readers.private && !readers.allowed && !allow;
}

export default function AutomationEditor({
  automation,
  prefill,
  server,
  projects,
  agents,
  template,
  onClose,
  onSaved,
}: {
  automation: Automation | null;
  template?: Template;
  /// "Automate this session": fields taken from the session, and the prompt drafted from it.
  prefill?: Prefill | null;
  server: string;
  projects: Project[];
  agents: Harness[];
  onClose: () => void;
  onSaved: (id: string) => void;
}) {
  const availability = useAgentAvailability(server);
  const missing = (h: Harness) => availability?.some((agent) => agent.harness === h && !agent.available);
  const [spec, setSpec] = useState<Spec>(
    () =>
      automation?.spec ?? {
        name: template?.name ?? "",
        prompt: template?.prompt ?? "",
        project: displayPath(projects[0]?.path ?? ""),
        harness: agents.find((agent) => !missing(agent)) ?? agents[0],
        model: "",
        stance: "manual",
        effort: null,
        schedule: template ? { frequency: "weekly", weekday: 0, time: "09:00:00", timezone: "UTC", date: null } : defaultSchedule(),
        board: null,
        ...prefill?.spec,
      },
  );
  const [drafting, setDrafting] = useState(!!prefill);
  const [draftNote, setDraftNote] = useState("");
  /// A draft that landed after the reader had typed, offered rather than written over their text.
  const [spare, setSpare] = useState<{ text: string; label: string } | null>(null);
  const typed = useRef(spec.prompt);
  typed.current = spec.prompt;
  useEffect(() => {
    if (!prefill) return;
    let current = true;
    void invoke<Draft>("draft_automation", { sessionId: prefill.sessionId }, server).then(
      (draft) => {
        if (!current) return;
        const text = draft.prompt ?? draft.firstPrompt;
        const why = draft.prompt ? "" : ` Couldn't draft one: ${draft.error ?? "no reason given"}`;
        if (typed.current.trim()) {
          setSpare({ text, label: draft.prompt ? "Use the drafted prompt" : "Use the session's first prompt" });
          setDraftNote(`Kept what you typed.${why}`);
          return;
        }
        setSpec((s) => ({ ...s, prompt: text }));
        setDraftNote(draft.prompt ? "Drafted from the session. Each run starts fresh, so check it stands on its own." : `This is the session's first prompt.${why}`);
      },
      (e) => {
        if (current) setDraftNote(`Couldn't draft a prompt: ${String(e)}`);
      },
    ).finally(() => {
      if (current) setDrafting(false);
    });
    return () => {
      current = false;
    };
  }, [prefill, server]);
  const board = spec.board ?? null;
  const readers = useBoardChannel(board?.channel ?? "", server);
  const [allow, setAllow] = useState(false);
  const offered = stances.filter((s) => spec.harness && honoursMode(spec.harness, s.id));
  const [models, setModels] = useState<Model[]>([]);
  const [modelError, setModelError] = useState("");
  const [preview, setPreview] = useState<{ schedule: Schedule; at?: string; error?: string }>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const schedule = spec.schedule;
  const fromBoard = !!automation?.spec.board;
  const update = (patch: Partial<Spec>) => setSpec((s) => ({ ...s, ...patch }));
  const scheduleChange = (patch: Partial<Schedule>) => update({ schedule: { ...schedule, ...patch } });
  useEffect(() => {
    let current = true;
    setModels([]);
    setModelError("");
    if (spec.harness)
      void invoke<Model[]>("list_models", { harness: spec.harness }, server).then(
        (rows) => {
          if (current) setModels(rows);
        },
        (e) => {
          if (current) setModelError(String(e));
        },
      );
    return () => {
      current = false;
    };
  }, [spec.harness, server]);
  useEffect(() => {
    if (board) return;
    let current = true;
    const timeout = window.setTimeout(() => {
      void invoke<string>("preview_automation", { schedule }, server).then(
        (at) => {
          if (current) setPreview({ schedule, at });
        },
        (e) => {
          if (current) setPreview({ schedule, error: String(e) });
        },
      );
    }, 120);
    return () => {
      current = false;
      window.clearTimeout(timeout);
    };
  }, [schedule, server, board]);
  const unchanged = automation && JSON.stringify(schedule) === JSON.stringify(automation.spec.schedule);
  const finished = unchanged && schedule.frequency === "once" && !automation.nextRun;
  const next = !finished && preview?.schedule === schedule ? preview.at : null;
  const expiredWhilePaused = unchanged && schedule.frequency === "once" && !automation.enabled
    && automation.nextRun && new Date(automation.nextRun).getTime() <= Date.now();
  const valid = board
    ? readers.connected === true && !!board.channel.trim() && (board.mode !== "worker" || board.labels.length > 0) && !postsUnchecked(spec, readers.value, allow)
    : !!unchanged || !!next;
  const offeredEfforts = models.find((m) => m.id === spec.model)?.efforts ?? [];
  // Kept on screen when the list lacks it, so nothing is saved the reader cannot see.
  const efforts = spec.effort && !offeredEfforts.includes(spec.effort) ? [...offeredEfforts, spec.effort] : offeredEfforts;
  const projectAvailable = projects.some((p) => displayPath(p.path) === spec.project);
  const agentAvailable = agents.includes(spec.harness) && !missing(spec.harness);
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (saving || !valid || !projectAvailable || !agentAvailable) return;
    setSaving(true);
    setError("");
    try {
      if (board && allow && readers.value && !readers.value.private)
        await invoke("board_allow_channel", { channel: board.channel, allowed: true }, server);
      onSaved(await invoke<string>("save_automation", { id: automation?.id, spec }, server));
    } catch (e) {
      setError(String(e));
      setSaving(false);
    }
  }
  return (
    <form className="flex min-h-0 min-w-0 flex-1 flex-col" onSubmit={submit}>
      <header className="flex min-h-11 flex-wrap items-center gap-2 border-b px-3 py-2 text-ui">
        <button type="button" className="text-muted-foreground hover:text-foreground" disabled={saving} onClick={onClose}>Automations</button>
        <span aria-hidden="true">›</span>
        <h1 className="mr-auto font-medium">{automation ? "Edit automation" : prefill ? "Automate this session" : "New automation"}</h1>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" disabled={saving} onClick={onClose}>
              Cancel
            </Button>
            <Button disabled={!valid || saving || !agentAvailable || !projectAvailable}>
              {automation ? "Save changes" : "Create automation"}
            </Button>
          </div>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto grid max-w-3xl gap-6 px-5 py-8">
          <input aria-label="Name" autoFocus required placeholder="Automation name"
            className="min-w-0 rounded-md bg-transparent text-[22px] font-medium tracking-tight focus-visible:outline-ring"
            value={spec.name} onChange={e => update({ name: e.target.value })}/>
          {template && <p className="text-sm text-muted-foreground">{template.description}</p>}
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
            <Field label="Project">
              <SelectField
                label="Project"
                required
                value={spec.project}
                placeholder={projects.length ? "Choose a project" : "Attach a project first"}
                onChange={(project) => update({ project })}
                options={[
                  ...(spec.project && !projectAvailable ? [{ value: spec.project, label: `${spec.project} (unavailable)`, disabled: true }] : []),
                  ...projects.map((p) => ({ value: displayPath(p.path), label: p.name })),
                ]}
              />
            </Field>
            <Field label="Agent">
              <SelectField
                label="Agent"
                required
                value={spec.harness ?? null}
                placeholder={agents.length ? "Choose an agent" : "Enable an agent with manual approvals"}
                onChange={(harness) => {
                  update({ harness, model: "", effort: null, stance: honoursMode(harness, spec.stance) ? spec.stance : "manual" });
                }}
                options={[
                  ...(spec.harness && !agents.includes(spec.harness) ? [{ value: spec.harness, label: `${AGENT_NAMES[spec.harness]} (disabled)`, disabled: true }] : []),
                  ...agents.map((h) => ({ value: h, label: missing(h) ? `${AGENT_NAMES[h]} (not installed)` : AGENT_NAMES[h], disabled: missing(h) })),
                ]}
              />
            </Field>
          </div>
          {(models.length > 0 || spec.model) && (
            <Field label="Model">
              <SelectField
                label="Model"
                value={spec.model}
                onChange={(model) => {
                  const offered = models.find((m) => m.id === model)?.efforts ?? [];
                  update({ model, effort: spec.effort && offered.includes(spec.effort) ? spec.effort : null });
                }}
                options={[
                  { value: "", label: "Agent default" },
                  ...(spec.model && !models.some((m) => m.id === spec.model) ? [{ value: spec.model, label: spec.model }] : []),
                  ...models.map((m) => ({ value: m.id, label: m.label })),
                ]}
              />
            </Field>
          )}
          {efforts.length > 0 && (
            <Field label="Effort">
              <SelectField<Effort | "">
                label="Effort"
                value={spec.effort ?? ""}
                onChange={(effort) => update({ effort: effort || null })}
                options={[
                  { value: "", label: "Model default" },
                  ...efforts.map((e) => ({ value: e, label: EFFORT_LABELS[e] })),
                ]}
              />
            </Field>
          )}
          {modelError && <p role="alert">{modelError}</p>}
          <Field label="Permissions">
            <SelectField
              label="Permissions"
              value={spec.stance}
              onChange={(stance) => update({ stance })}
              options={offered.map(({ id: value, label }) => ({ value, label }))}
            />
          </Field>
          {spec.stance === "manual" && !spec.board && (
            <p className="text-ui text-muted-foreground">
              A run stops at its first approval card and waits for you.
            </p>
          )}
          {spec.stance === "bypassPermissions" && (
            <p className="text-ui text-muted-foreground">
              Runs every command and edit without asking. Nobody is there to stop it, so keep the prompt narrow.
            </p>
          )}
          <section className="grid gap-3 rounded-2xl border bg-card p-4">
          <div className="grid gap-1.5 border-t border-border pt-4 text-ui font-medium">
            Starts on
            <div role="radiogroup" aria-label="Starts on" className="grid grid-cols-2 gap-2">
              {([
                [false, Clock3, "A schedule"],
                [true, MessagesSquare, "Board messages"],
              ] as const).map(([onBoard, Icon, label]) => (
                <button
                  key={label}
                  type="button"
                  role="radio"
                  aria-checked={!!board === onBoard}
                  className={
                    "flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-left " +
                    (!!board === onBoard ? "border-primary bg-primary/5" : "border-border hover:bg-muted/40")
                  }
                  onClick={() => {
                    if (onBoard === !!board) return;
                    // A Board automation's own schedule is parked in the past, so it starts over.
                    update(
                      onBoard
                        ? { board: automation?.spec.board ?? blankBoardTrigger() }
                        : { board: null, schedule: fromBoard ? defaultSchedule() : schedule },
                    );
                  }}
                >
                  <Icon className="size-4 shrink-0 text-muted-foreground" />
                  {label}
                </button>
              ))}
            </div>
          </div>
          {board ? (
            <BoardFields
              trigger={board}
              readers={readers}
              allow={allow}
              bypass={spec.stance === "bypassPermissions"}
              onAllow={setAllow}
              onChange={(patch) => update({ board: { ...board, ...patch } })}
            />
          ) : (
            <>
              <ScheduleFields schedule={schedule} onChange={scheduleChange} />
              <p aria-live="polite" className="flex items-center gap-2 text-ui text-muted-foreground">
                <Clock3 className="size-4 shrink-0" />
                {next
                  ? (automation && !automation.enabled ? "When resumed · " : "Next run · ") + stamp(next, schedule.timezone)
                  : finished
                    ? "Schedule finished"
                    : expiredWhilePaused
                      ? "The scheduled time has passed. Resuming will mark this run as skipped."
                      : (preview?.schedule === schedule && preview.error) || "Checking schedule…"}
              </p>
            </>
          )}
          </section>
          <Field label="Instructions">
            <textarea
              required
              rows={6}
              className={inputClassName + " h-auto resize-y rounded-2xl bg-card p-4 text-sm leading-relaxed"}
              value={spec.prompt}
              placeholder={drafting ? "Drafting a prompt from the session…" : undefined}
              aria-busy={drafting}
              onChange={(e) => update({ prompt: e.target.value })}
            />
          </Field>
          {prefill && (drafting || draftNote) && (
            <p aria-live="polite" className="-mt-2 flex items-start gap-2 text-ui text-muted-foreground">
              {drafting && <LoaderCircle className="mt-0.5 size-4 shrink-0 animate-spin" />}
              <span>
                {drafting ? "Reading the conversation…" : draftNote}
                {spare && (
                  <>
                    {" "}
                    <button
                      type="button"
                      className="cursor-pointer text-foreground underline underline-offset-2"
                      onClick={() => {
                        update({ prompt: spare.text });
                        setSpare(null);
                        setDraftNote("");
                      }}
                    >
                      {spare.label}
                    </button>
                  </>
                )}
              </span>
            </p>
          )}
          {error && <p role="alert" className="text-ui text-destructive">{error}</p>}
        </div>
      </div>
    </form>
  );
}
