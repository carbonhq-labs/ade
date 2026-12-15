import { useState } from "react";
import { BookOpen, Pencil, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input, inputClassName } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select-field";
import { sizeAllowed } from "@/lib/taskOptions";
import { cn } from "@/lib/utils";
import { looksSecret } from "@/lib/wake";
import type { Machine, Overview, Project, Workspace } from "@/lib/workspaceCloud";
import { useSetupReview } from "./SetupReview";

export type Draft = {
  title: string; prompt: string; mode: "reader" | "writer"; paths?: string[]; dependsOn?: number[];
};
export type Execute = (action: "crewPlan" | "crewStart" | "crewAnswer" | "crewCancel" | "crewReport",
  data: object, writerWeight?: number) => void;

export const area = cn(inputClassName, "h-auto resize-y py-2");
const blank: Draft = { title: "", prompt: "", mode: "reader" };

function editable(task: Draft): Draft {
  return {
    ...task,
    title: looksSecret(task.title) ? "" : task.title,
    prompt: looksSecret(task.prompt) ? "" : task.prompt,
    paths: task.paths?.filter(path => !looksSecret(path)),
  };
}

function clean({ title, prompt, mode, paths, dependsOn }: Draft): Draft {
  return {
    title: title.trim(), prompt: prompt.trim(), mode,
    ...(mode === "reader" && { paths: paths?.map(path => path.trim()).filter(Boolean) ?? [] }),
    ...(dependsOn?.length && { dependsOn }),
  };
}

function problem({ title, prompt, mode, paths = [], dependsOn = [] }: Draft, index: number) {
  if (looksSecret(title) || looksSecret(prompt) || paths.some(looksSecret)) return "Remove any secrets before starting.";
  if (!title || title.length > 80 || !prompt || prompt.length > 4000) return "Enter a title and instructions.";
  if (dependsOn.some(n => !Number.isInteger(n) || n < 1 || n > index)) return "Choose earlier tasks only.";
  if (mode === "reader" && (!paths.length || paths.length > 6 || paths.some(path =>
    path.length > 512 || path.includes("\\") || path.split("/").some(part => !part || part.startsWith("."))))) {
    return "Choose 1–6 visible project files. Use relative paths up to 512 characters each.";
  }
}

function without(tasks: Draft[], index: number) {
  return tasks.filter((_, i) => i !== index).map(task => ({
    ...task, dependsOn: task.dependsOn?.filter(n => n !== index + 1).map(n => n > index + 1 ? n - 1 : n),
  }));
}

function DraftRow({ tasks, index, change }: { tasks: Draft[]; index: number; change: (tasks: Draft[]) => void }) {
  const task = tasks[index];
  const position = index + 1;
  const deps = task.dependsOn ?? [];
  function patch(fields: Partial<Draft>) {
    change(tasks.map((t, i) => i === index ? { ...t, ...fields } : t));
  }
  return <div className="grid min-w-0 gap-2 rounded-xl bg-muted/40 p-3 ring-1 ring-border">
    <div className="flex flex-wrap items-center gap-2">
      <span className="mr-auto font-medium">Task {position}</span>
      <div className="flex gap-0.5 rounded-lg bg-(--surface-well) p-0.5" role="group" aria-label={`Task ${position} mode`}>
        {(["reader", "writer"] as const).map(mode =>
          <Button key={mode} size="xs" variant="ghost" aria-pressed={task.mode === mode} onClick={() => patch({ mode })}
            className="text-muted-foreground aria-pressed:bg-(--surface-thumb) aria-pressed:text-foreground aria-pressed:shadow-(--shadow-button)">
            {mode === "reader" ? <><BookOpen />Reader</> : <><Pencil />Writer</>}
          </Button>)}
      </div>
      {tasks.length > 1 && <Button size="icon-sm" variant="ghost" aria-label={`Remove task ${position}`}
        onClick={() => change(without(tasks, index))}><Trash2 /></Button>}
    </div>
    <Input aria-label={`Task ${position} title`} placeholder="Title" maxLength={80} value={task.title}
      onChange={e => patch({ title: e.target.value })} />
    <textarea className={area} aria-label={`Task ${position} instructions`} placeholder="What should this task do?"
      rows={2} maxLength={4000} value={task.prompt} onChange={e => patch({ prompt: e.target.value })} />
    {task.mode === "reader" && <label className="grid gap-1 text-xs text-muted-foreground">
      Project files · 1–6 paths, one per line
      <textarea className={cn(area, "font-mono text-foreground md:text-xs")} rows={2} aria-label={`Task ${position} project files`} placeholder="src/index.ts" spellCheck={false}
        value={task.paths?.join("\n") ?? ""} onChange={e => patch({ paths: e.target.value.split("\n") })} />
    </label>}
    {index > 0 && <fieldset className="grid min-w-0 gap-1">
      <legend className="mb-1 text-xs text-muted-foreground">Wait for</legend>
      {tasks.slice(0, index).map((prior, i) => <label key={i} className="flex items-start gap-2">
        <input className="mt-0.5" type="checkbox" checked={deps.includes(i + 1)} onChange={e => patch({
          dependsOn: e.target.checked ? [...deps, i + 1].sort((a, b) => a - b) : deps.filter(n => n !== i + 1),
        })} />
        {i + 1}. {prior.title.trim() || "Untitled task"}
      </label>)}
    </fieldset>}
  </div>;
}

export function CrewDrafts({ w, project, m, overview, initial, working, provider, execute, enabled, replacing }: {
  w: Workspace; project: Project; m: Machine; overview: Overview; initial?: Draft[]; working: boolean;
  provider: string; execute: Execute; enabled: boolean; replacing: boolean;
}) {
  const [goal, setGoal] = useState("");
  const [drafts, setDrafts] = useState<Draft[]>(() => initial?.map(editable) ?? []);
  const [model, setModel] = useState("");
  const [size, setSize] = useState("");
  const tasks = drafts.map(clean);
  const readers = tasks.some(t => t.mode === "reader");
  const writers = tasks.filter(t => t.mode === "writer").length;
  const sizes = overview.sizes.filter(s => sizeAllowed(w, s));
  const writer = sizes.find(s => s.id === (size || project.size || m.size)) ?? (!size ? sizes[0] : undefined);
  const { review, expectedSetup, repositories } = useSetupReview(w, writers ? project : undefined, overview.user.id, m.id);
  const invalid = tasks.findIndex((t, i) => problem(t, i));
  const blocked = !enabled || m.state !== "running" || invalid >= 0 || tasks.length > 8 ||
    (readers && (!model.trim() || looksSecret(model))) || (!!writers && (!writer || expectedSetup === undefined));
  if (!tasks.length) return <div className="grid gap-3">
    <label className="grid gap-2">
      <span className="font-medium">What should the crew work on?</span>
      <textarea className={area} rows={3} maxLength={2000} value={goal} onChange={e => setGoal(e.target.value)}
        placeholder="Review the new checkout flow and fix any gaps in test coverage." />
    </label>
    <p className="text-muted-foreground">The parent agent will draft up to 8 tasks. Your goal appears in the parent conversation. Review and edit the tasks before starting.</p>
    {working && <p role="status">Wait for the parent agent to finish before asking for a plan.</p>}
    {looksSecret(goal) && <p role="alert">Remove any secrets from the goal.</p>}
    <div className="flex flex-wrap justify-end gap-2">
      <Button variant="outline" size="sm" onClick={() => setDrafts([blank])}><Plus />Add manually</Button>
      <Button size="sm" disabled={!enabled || working || m.state !== "running" || !goal.trim() || looksSecret(goal)}
        onClick={() => execute("crewPlan", { goal: goal.trim() })}>Ask for a plan</Button>
    </div>
  </div>;
  return <div className="grid min-w-0 gap-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-medium">Review tasks · {tasks.length} of 8</h3>
      <Button size="xs" variant="ghost" onClick={() => setDrafts([])}>Start over</Button>
    </div>
    {drafts.map((_, i) => <DraftRow key={i} index={i} tasks={drafts} change={setDrafts} />)}
    {tasks.length < 8 && <Button size="sm" className="justify-self-start" variant="outline"
      onClick={() => setDrafts([...drafts, blank])}><Plus />Add task</Button>}
    {readers && <div className="grid gap-1.5">
      <label className="grid gap-1.5 font-medium">Reader model · {provider}
        <Input placeholder="Model API ID" spellCheck={false} autoComplete="off" className="font-normal" value={model}
          onChange={e => setModel(e.target.value)} />
      </label>
      <p className="text-xs text-muted-foreground">Each reader runs without tools on the parent machine. It sends up to 48 KiB of the selected live files to {provider}.</p>
      {looksSecret(model) && <p role="alert">Enter a model ID, not a key.</p>}
    </div>}
    {writers > 0 && <div className="grid min-w-0 gap-2">
      <h3 className="font-medium">Writer machines · {writers}</h3>
      <SelectField label="Writer size" value={writer?.id ?? null} onChange={setSize}
        options={sizes.map(s => ({ value: s.id, label: `${s.id} · ${s.cpu} CPU / ${s.ram} GB · ${s.weight}× minutes each` }))} />
      <p className="text-xs text-muted-foreground">Each writer starts a private {m.harness} task on a separate machine using your connections and this setup, without uncommitted parent changes.</p>
      {project.copyVersion && <p className="text-xs text-muted-foreground">Uses the uploaded copy of {project.fileCount} files.</p>}
      {!writer && <p role="alert">Choose an available writer size before starting.</p>}
      {review}
    </div>}
    <div className="grid gap-2 border-t pt-3">
      <p className="text-xs text-muted-foreground">Everyone with access to the parent and project sees task titles, modes, status and dependencies.
        {replacing && " Starting replaces the previous batch and its reports."}</p>
      <div className="flex flex-wrap items-center justify-end gap-2">
        {invalid >= 0 && <p className="mr-auto flex-1 text-xs text-muted-foreground">Task {invalid + 1}: {problem(tasks[invalid], invalid)}</p>}
        <Button size="sm" disabled={blocked} onClick={() => execute("crewStart", {
          tasks, ...(readers && { readerModel: model.trim() }),
          ...(writers && { writerSize: writer?.id, expectedSetup, expectedCopy: project.copyVersion, expectedBranch: expectedSetup === 0 ? repositories?.[0]?.branch : undefined }),
        }, writers ? writer?.weight : undefined)}>Approve and start</Button>
      </div>
    </div>
  </div>;
}
