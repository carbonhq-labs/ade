import { useRef, useState } from "react";
import { ChevronRight, Copy, Plus, Sparkles, SquarePen, X } from "lucide-react";
import AgentIcon from "@/components/AgentIcon";
import BoardFields, { useBoardChannel } from "@/components/automations/BoardFields";
import TimezoneField from "@/components/automations/TimezoneField";
import { frequencies, MAX_INTERVAL, MIN_INTERVAL, stances, weekdays, type Schedule } from "@/components/automations/types";
import { useBoardOwner } from "@/components/board/BoardOwner";
import ProfileAvatar from "@/components/profile/ProfileAvatar";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { honoursMode } from "@/lib/permission";
import type { Project } from "@/types/events";
import { models } from "../composerModels";
import { IconButton, Mark, Pick } from "./Controls";
import { sources, trigger, when, type Recipe, type Trigger } from "./recipes";

function ScheduleRow({ value, update }: { value: Schedule; update: (s: Schedule) => void }) {
  const { frequency, weekday, time, date, timezone, every } = value;
  const set = (patch: Partial<Schedule>) => update({ ...value, ...patch });
  return <>
    <Pick compact label="Frequency" selected={frequencies[frequency]} options={Object.values(frequencies)}
      onPick={label => {
        const frequency = (Object.keys(frequencies) as Schedule["frequency"][]).find(key => frequencies[key] === label)!;
        set({ frequency, weekday: frequency === "weekly" ? 0 : null, date: null, every: frequency === "interval" ? 60 : null });
      }} />
    {frequency === "weekly" && <Pick compact label="Day" selected={weekdays[weekday ?? 0]} options={weekdays}
      onPick={day => set({ weekday: weekdays.indexOf(day) })}><span>on</span>{weekdays[weekday ?? 0]}</Pick>}
    {frequency === "once" && <input type="date" required aria-label="Date" value={date ?? ""} onChange={e => set({ date: e.target.value })} />}
    {frequency === "interval" && <>
      every <input type="number" aria-label="Interval in minutes" required min={MIN_INTERVAL} max={MAX_INTERVAL} value={every ?? ""}
        onChange={e => set({ every: e.target.value ? Number(e.target.value) : null })} /> minutes starting
    </>}
    <label className="inline-flex items-center gap-1.5">
      <span className="text-muted-foreground">at</span>
      <input type="time" required aria-label="Time" value={time.slice(0, 5)}
        onChange={e => set({ time: e.target.value && e.target.value + ":00" })} />
    </label>
    <div className="auto-value"><span>in</span><TimezoneField value={timezone} onChange={timezone => set({ timezone })} /></div>
  </>;
}

function BoardTriggerFields({ value, update, bypass }: {
  value: Extract<Trigger, {source: "Board"}>; update: (t: Trigger) => void; bypass: boolean;
}) {
  const readers = useBoardChannel(value.board.channel, "local");
  const [allow, setAllow] = useState(false);
  return <BoardFields trigger={value.board} readers={readers} allow={allow} bypass={bypass} onAllow={setAllow}
    onChange={patch => update({ ...value, board: { ...value.board, ...patch } })} />;
}

function TriggerRow({ value, update, duplicate, remove, bypass }: {
  value: Trigger; update: (t: Trigger) => void; duplicate: () => void; remove: () => void; bypass: boolean;
}) {
  return <div className="auto-surface grid grid-cols-1 gap-3 px-4 py-3">
    <div className="flex items-start gap-1">
      <div className="auto-trigger flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
        <Pick compact label="Trigger" selected={value.source} options={sources}
          onPick={source => { if (source !== value.source) update(trigger(source)); }}>
          <Mark source={value.source} />{value.source === "Schedule" ? "On a schedule" : value.source}
        </Pick>
        {value.source === "Schedule" ? <ScheduleRow value={value.schedule} update={schedule => update({ ...value, schedule })} /> :
          value.source !== "Board" && <>
            <span className="text-muted-foreground">{{ Slack: "New messages in", Linear: "Issues marked ready in", Webhook: "Event name" }[value.source]}</span>
            <input aria-label={{ Slack: "Channel", Linear: "Team", Webhook: "Event name" }[value.source]} required pattern=".*\S.*"
              value={value.target} onChange={e => update({ ...value, target: e.target.value })} />
          </>}
      </div>
      <IconButton label="Duplicate trigger" onClick={duplicate}><Plus /></IconButton>
      <IconButton label="Remove trigger" onClick={remove}><X /></IconButton>
    </div>
    {value.source === "Board" && <BoardTriggerFields {...{ value, update, bypass }} />}
  </div>;
}

const choices = (["claude_code", "codex", "grok", "vibe"] as const).flatMap(harness =>
  models[harness].map(model => ({ ...model, harness, name: (harness === "claude_code" ? "Claude " : "") + model.label })));
const zones = new Set(["UTC", ...(Intl.supportedValuesOf?.("timeZone") ?? [])]);

export function Editor({ initial, editing, projects, error, onClose, onSave }: {
  initial: Recipe; error: string; editing: boolean; projects: Project[]; onClose: () => void; onSave: (draft: Recipe) => void;
}) {
  const owner = useBoardOwner();
  const [spec, setSpec] = useState(initial);
  const [extra, setExtra] = useState(initial.stance !== "auto" || !!initial.effort);
  const instructions = useRef<HTMLTextAreaElement>(null);
  const set = (patch: Partial<Recipe>) => setSpec(prev => ({ ...prev, ...patch }));
  const project = projects.find(p => p.path === spec.project);
  const agent = choices.find(c => c.harness === spec.harness && c.id === spec.model);
  const modes = stances.filter(s => honoursMode(spec.harness, s.id));
  const triggers = spec.triggers;
  const invalidZone = triggers.some(t => t.source === "Schedule" && !zones.has(t.schedule.timezone));
  const valid = project && spec.name.trim() && spec.prompt.trim() && triggers.length && !invalidZone &&
    triggers.every(t => t.source !== "Board" || (t.board.channel.trim() && (t.board.mode !== "worker" || t.board.labels.length)));
  return <form className="auto-page" aria-label={editing ? "Edit automation" : "New automation"}
    onSubmit={e => { e.preventDefault(); if (valid) onSave({ ...spec, name: spec.name.trim() }); }}>
    <header>
      <button className="truncate text-muted-foreground hover:text-foreground" type="button" onClick={onClose}>Automations</button>
      <ChevronRight className="size-3! text-muted-foreground" />
      <span className="mr-auto truncate">{editing ? "Edit automation" : "New automation"}</span>
      <Button type="button" variant="ghost" size="sm" className="rounded-full text-muted-foreground" onClick={onClose}>Cancel</Button>
      <button className="auto-pill" type="submit" disabled={!valid}>{editing ? "Save changes" : "Create automation"}</button>
    </header>
    <div className="min-h-0 flex-1 overflow-y-auto scrollbar-overlay">
      <div className="mx-auto grid grid-cols-1 max-w-3xl gap-8 px-4 py-8">
        {error && <p role="alert" className="text-destructive">{error}</p>}
        <div className="grid grid-cols-1 min-w-0 gap-4">
          <input autoFocus={!spec.name} aria-label="Automation name" required placeholder="Automation name" className="auto-title"
            value={spec.name} onChange={e => set({ name: e.target.value })} />
          <div className="flex flex-wrap gap-1.5">
            <Pick label="Thread" options={["New thread each run", "Reuse the last thread"]} selected={spec.reuse ? "Reuse the last thread" : "New thread each run"}
              onPick={v => set({ reuse: v === "Reuse the last thread" })}>
              <SquarePen />{spec.reuse ? "Reuse the last thread" : "New thread each run"}
            </Pick>
            <Pick label="Project" options={projects.map(p => p.name)} selected={project?.name}
              onPick={name => set({ project: projects.find(p => p.name === name)!.path })}>
              <Copy />{project?.name ?? "Select project"}
            </Pick>
            <Pick label="Assignee" options={["Me", "Sam"]} selected={spec.assignee} onPick={assignee => set({ assignee })}>
              <ProfileAvatar size={16} avatar={spec.assignee === "Me" ? owner?.avatar ?? null : null}
                name={spec.assignee === "Me" ? owner?.name ?? "Matthieu" : spec.assignee} className="rounded-md" />
              {spec.assignee === "Me" ? owner?.name ?? "Matthieu" : spec.assignee}
            </Pick>
            <Pick label="Model" options={choices.map(c => c.name)} selected={agent?.name} onPick={name => {
              const selected = choices.find(c => c.name === name)!;
              set({ harness: selected.harness, model: selected.id, effort: null,
                stance: honoursMode(selected.harness, spec.stance) ? spec.stance : "manual" });
            }}>
              <AgentIcon brand harness={spec.harness} />{agent?.name || spec.model || "Default model"}
            </Pick>
            <IconButton label={extra ? "Hide run options" : "More run options"} onClick={() => setExtra(!extra)}>{extra ? <X /> : <Plus />}</IconButton>
          </div>
          {extra && <div className="flex flex-wrap gap-2">
            <Pick label="Permissions" selected={modes.find(m => m.id === spec.stance)?.label ?? spec.stance}
              options={modes.map(m => m.label)} onPick={label => set({ stance: modes.find(m => m.label === label)!.id })} />
            <Pick label="Effort" selected={spec.effort ?? "Default effort"} options={["Default effort", ...agent?.efforts ?? []]}
              onPick={value => set({ effort: agent?.efforts?.find(e => e === value) ?? null })} />
          </div>}
          {!project && <p role="alert">Choose an attached project to create this automation.</p>}
        </div>
        <div className="grid grid-cols-1 gap-1">
          <h2>When to run</h2>
          <div aria-live="polite">{triggers.map(when).join(" or ") || "Add a trigger to start this automation."}</div>
        </div>
        <textarea className="auto-description" rows={1} aria-label="Description" placeholder="Add a short description"
          value={spec.description} onChange={e => set({ description: e.target.value })} />
        <section className="grid grid-cols-1 min-w-0 gap-2">
          <h2>Triggers
            <DropdownMenu>
              <DropdownMenuTrigger asChild><Button type="button" variant="ghost" size="xs" className="rounded-full"><Plus />Add trigger</Button></DropdownMenuTrigger>
              <DropdownMenuContent className="workspace-menu w-44" align="end">
                {sources.map(source => <DropdownMenuItem key={source} onSelect={() => set({ triggers: [...triggers, trigger(source)] })}>
                  <Mark source={source} />{source}
                </DropdownMenuItem>)}
              </DropdownMenuContent>
            </DropdownMenu>
          </h2>
          {triggers.map((value, i) => <TriggerRow key={i} value={value} bypass={spec.stance === "bypassPermissions"}
            update={t => set({ triggers: triggers.map((item, index) => index === i ? t : item) })}
            duplicate={() => set({ triggers: [...triggers.slice(0, i + 1), value, ...triggers.slice(i + 1)] })}
            remove={() => set({ triggers: triggers.filter((_, index) => i !== index) })} />)}
          {invalidZone && <p role="alert" className="text-destructive">Choose a timezone from the list.</p>}
        </section>
        <section className="grid grid-cols-1 min-w-0 gap-2">
          <h2>Instructions
            <Pick compact end label="Insert skill" options={["code-review", "great-ui", "tdd", "technical-writing"]} onPick={skill => {
              const field = instructions.current!;
              const start = field.selectionStart;
              const token = "/" + skill + " ";
              set({ prompt: spec.prompt.slice(0, start) + token + spec.prompt.slice(field.selectionEnd) });
              requestAnimationFrame(() => { field.focus(); field.setSelectionRange(start + token.length, start + token.length); });
            }}><Sparkles />Skill</Pick>
          </h2>
          <textarea ref={instructions} required rows={4} className="auto-surface auto-instructions" aria-label="Instructions"
            placeholder="What should Carbon do each time this runs?" value={spec.prompt} onChange={e => set({ prompt: e.target.value })} />
        </section>
      </div>
    </div>
  </form>;
}
