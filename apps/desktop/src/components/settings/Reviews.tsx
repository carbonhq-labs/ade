import { useEffect, useRef, useState } from "react";
import { ChevronDown, Settings as SettingsIcon } from "lucide-react";
import LogoOrb from "../LogoOrb";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select-field";
import { readWorkflow, usePrivateWorkflow } from "@/components/cloud/PrivateWorkflow";
import { sizeAllowed } from "@/lib/taskOptions";
import { hasPrivateWorkflows, openCloudSettings, external, request, type Project, type Workspace, type Overview, type Provider } from "@/lib/workspaceCloud";

const modes = [
  { value: "off", label: "Off" },
  { value: "once", label: "Once per PR" },
  { value: "always", label: "On every push" },
  { value: "manual", label: "Manual only" },
] as const;
const thresholds = [
  { value: "high", label: "High only" },
  { value: "medium", label: "Medium and high" },
  { value: "low", label: "All severities" },
] as const;
const statuses = [
  { value: "open", label: "Open" },
  { value: "resolved", label: "Resolved" },
  { value: "irrelevant", label: "Irrelevant" },
] as const;
type Finding = {
  id: string; pr: number; sha: string; path: string; line: number; side: "LEFT" | "RIGHT";
  status: typeof statuses[number]["value"]; severity: typeof thresholds[number]["value"];
  confidence: "confirmed" | "investigate"; category: "bug" | "risk" | "maintainability" | "refactor";
  body: string; posted: boolean; unconfirmed?: boolean;
};
type Run = {
  id: string; pr: number; sha: string; state: string; url?: string; started: number;
  coverage?: {
    total: number; reviewed: number; passes: number; completed: number; incomplete: boolean;
    mergeBase: string; skipped: { path: string; reason: string }[];
  };
};
type Settings = {
  enabled?: boolean; base?: string; authors?: string; ignore?: string; paths?: string; labels?: string;
  instructions?: string; cap?: number; harness?: string; provider?: string; error?: string; expectedSetup?: number;
  mode: typeof modes[number]["value"]; threshold: Finding["severity"]; investigate: boolean;
  history: Run[]; findings: Finding[];
};

export function Reviews({ w, overview }: { w: Workspace; overview: Overview }) {
  const projects = w.projects.filter(p => p.creator === overview.user.id && p.repo && !p.archived && (!overview.hosted || p.audience === "private"));
  const [selected, select] = useState("");
  if (overview.hosted && !hasPrivateWorkflows(overview)) return null;
  const project = projects.find(p => p.id === selected) ?? projects[0];
  return <section className="settings-section" data-setting="Automatic reviews">
    {!overview.hosted && <h2>Automatic reviews</h2>}
    <div className="settings-card settings-rows">
      {!project ? <div className="flex flex-wrap items-center justify-between gap-2"><p>Only project owners can configure reviews. Add a GitHub project to get started.</p>
        {!overview.hosted && <Button size="sm" onClick={() => openCloudSettings.emit("workspaceProjects")}>Add project</Button>}</div> :
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0 wrap-anywhere">Repository
            <p className="text-xs text-muted-foreground">Owner: {overview.user.name} {overview.user.email && `(${overview.user.email})`}</p>
          </div>
          <SelectField label="Repository" roundedMenu className="max-w-full" value={project.id} onChange={select}
            options={projects.map(p => ({ value: p.id, label: p.repo }))} />
        </div>}
    </div>
    {project && <ReviewForm key={project.id} w={w} project={project} overview={overview} />}
  </section>;
}

function active(run: Run) {
  return ["Queued", "Starting", "Reviewing", "Sending", "Publishing"].includes(run.state);
}

export function ReviewForm({ w, project, overview, pull }: { pull?: number; w: Workspace; project: Project; overview: Overview }) {
  const workspace = w.id;
  const id = project.id;
  const hosted = !!overview.hosted;
  const [settings, setSettings] = useState<Settings>();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [agent, setAgent] = useState("");
  const [mode, setMode] = useState<Settings["mode"]>();
  const [threshold, setThreshold] = useState<Settings["threshold"]>();
  const [accepted, setAccepted] = useState("");
  const pending = useRef(new Map<number, string>());
  const workflow = usePrivateWorkflow<Settings>(overview, workspace, `reviews.${id}`, updated => {
    setSettings(updated);
    setMode(undefined);
    setAccepted("");
  });
  const busy = saving || workflow.pending;
  const [refresh, setRefresh] = useState(false);
  const readFailed = hosted && !settings && !!error;
  useEffect(() => {
    if (busy || (!refresh && (readFailed || (settings && !settings.history.some(active))))) return;
    let live = true;
    const load = () => (hosted ? readWorkflow<Settings>(workspace, "reviewSettings", { project: id }, () => live)
      : request<Settings>("reviewSettings", { workspace, project: id }))
      .then(data => { if (live) setSettings(data); })
      .catch(e => { if (live) setError(String(e)); })
      .finally(() => { if (live && refresh) setRefresh(false); });
    const timer = settings && !refresh ? setTimeout(load, 5000) : undefined;
    if (!settings || refresh) void load();
    return () => { live = false; clearTimeout(timer); };
  }, [workspace, id, settings, busy, hosted, refresh, readFailed]);

  async function save(data: object) {
    if (hosted) {
      setError("");
      if (Object.keys(data).length) workflow.send("reviewSettings", { project: id, ...data });
      else setRefresh(true);
      return true;
    }
    setSaving(true); setError("");
    try {
      setSettings(await request<Settings>("reviewSettings", { workspace, project: id, ...data }));
      if ("enabled" in data) {
        setMode(undefined); setThreshold(undefined); setAgent(""); setAccepted("");
      }
      return true;
    } catch (e) { setError(String(e)); return false; }
    finally { setSaving(false); }
  }
  if (!settings) return <>{workflow.notice}{error ? <div role="alert">{error} <Button size="sm" disabled={busy} onClick={() => save({})}>Retry</Button></div>
    : !workflow.pending && <p role="status" className="px-4 text-muted-foreground">Loading reviews…</p>}</>;

  const agents = Object.entries(overview.agents).flatMap(([harness, providers]) => providers.filter(p => overview.connections.includes(p))
    .map(p => ({ value: harness + "/" + p, label: harness.replaceAll("_", " ") + " · " + p })));
  const savedAgent = settings.harness && `${settings.harness}/${settings.provider}`;
  const selected = hosted ? "claude_code/anthropic" : agent || savedAgent || agents[0]?.value || "";
  const connected = (value?: string) => hosted ? !!(overview.versions.github && overview.versions.anthropic) :
    overview.connections.includes("github") && agents.some(a => a.value === value);
  const expectedSetup = hosted || overview.projectSetup ? project.setupVersion ?? 0 : undefined;
  const stale = expectedSetup !== undefined && settings.enabled && (settings.expectedSetup ?? 0) !== expectedSetup;
  const size = overview.sizes.find(s => sizeAllowed(w, s));
  const simulated = overview.local;
  const unavailable = !hosted && (!overview.compute || overview.preview || (!simulated && overview.demo));
  const current = mode ?? settings.mode ?? "off";
  const enabled = current !== "off";
  const ready = !unavailable && !!settings.mode && (simulated || !!size);
  const canRun = ready && !!settings.enabled && settings.mode !== "off" && !stale && connected(savedAgent);
  const approval = (hosted || overview.checkoutReviews) && size ? { size: size.id, weight: size.weight,
    github: overview.versions.github, model: overview.versions[selected.split("/")[1] as Provider] } : undefined;
  const permission = JSON.stringify([current, selected, expectedSetup, simulated, size?.id, size?.weight, approval]);
  const consent = accepted === permission;
  const canSave = enabled ? ready && connected(selected) && consent : !!settings.enabled;

  async function run(pr: number) {
    if (!canRun || busy || !Number.isSafeInteger(pr) || pr < 1) return;
    if (settings?.history.some(r => r.pr === pr && active(r))) {
      setError(`A review of #${pr} is already in progress.`);
      return;
    }
    if (hosted) return void save({ run: pr });
    const requestId = pending.current.get(pr) ?? crypto.randomUUID();
    pending.current.set(pr, requestId);
    if (await save({ run: pr, requestId })) pending.current.delete(pr);
  }
  if (pull != null) {
    const latest = settings.history.find(r => r.pr === pull);
    const running = !!latest && active(latest);
    const configure = () => openCloudSettings.emit("workspaceReviews");
    return <div className="pull-review">
      {workflow.notice}
      <span role="status">{latest ? "Latest review · " + latest.state : "Not reviewed yet"}</span>
      <button className="pull-blue" onClick={configure}><SettingsIcon/>Review settings</button>
      {error && <p role="alert" className="text-destructive">{error}</p>}
      {canRun ? <>
        <div className="pull-control">
          <button disabled={busy || running} onClick={() => void run(pull)}>
            <LogoOrb state="idle" size={15}/>{busy || running ? "Reviewing…" : "Run Carbon review"}
          </button>
          <DropdownMenu>
            <DropdownMenuTrigger aria-label="Review options"><ChevronDown/></DropdownMenuTrigger>
            <DropdownMenuContent className="pull-menu" align="end">
              <DropdownMenuItem disabled>Per-review depth unavailable</DropdownMenuItem>
              <DropdownMenuItem onSelect={configure}><SettingsIcon/>Review settings</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        <span className="text-center">Uses workspace minutes{hosted ? " and your Anthropic key" : " and may post comments on GitHub"}.</span>
      </> : <p>Review unavailable with the saved settings.</p>}
    </div>;
  }
  return <>
    <div className="settings-card settings-rows">
      <form onSubmit={e => {
        e.preventDefault();
        if (!canSave || busy) return;
        if (hosted) {
          const fields = Object.fromEntries(new FormData(e.currentTarget));
          void save(enabled ? { ...fields, enabled, mode: current, cap: Number(fields.cap), harness: "claude_code",
            provider: "anthropic", expectedSetup, consent: approval } : { enabled: false });
          return;
        }
        if (!ready) {
          void save({ enabled: false, mode: "off", publish: false });
          return;
        }
        const data = Object.fromEntries(new FormData(e.currentTarget));
        const [harness, provider] = selected.split("/");
        void save({ ...data, enabled, mode: current, ...(enabled && approval && { consent: approval }), threshold: threshold ?? settings.threshold ?? "medium",
          investigate: data.investigate === "on", cap: Number(data.cap), publish: enabled && consent, harness, provider, expectedSetup });
      }}>
        <fieldset disabled={busy} className="grid min-w-0 grid-cols-1 gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>Review mode
              <p className="text-xs text-muted-foreground">{settings.enabled && !stale ? `Active: ${modes.find(m => m.value === settings.mode)?.label ?? "Automatic"}` : "Reviews off"}</p>
            </div>
            <SelectField label="Review mode" value={current} onChange={value => { setMode(value); setAccepted(""); }} options={modes} />
          </div>
          {settings.error && <p role="alert" className="wrap-anywhere text-destructive">{settings.error}</p>}
          {stale && <p role="alert">Project setup changed. Save again to resume reviews.</p>}
          {unavailable ? <p>This preview cannot run reviews or post to GitHub.</p> :
            !settings.mode ? <p>Update your Cloud worker to configure reviews.</p> :
            simulated ? <p>Simulation only. Carbon uses sample PR #1, with no GitHub posts or charges.</p> :
            size ? <p className="text-muted-foreground">{w.name} pays {size.weight}× workspace minutes for a {size.cpu} CPU / {size.ram} GB machine. {hosted ? "Anthropic bills your API key separately." : "Your model provider bills separately."}</p> :
            <p>No review machine is available on this plan.</p>}
          {ready && <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              {hosted ? <span>Claude Code · Anthropic</span> :
                <SelectField label="Review agent" className="max-w-full" value={selected} onChange={value => { setAgent(value); setAccepted(""); }} options={agents} />}
              <label className="flex items-center gap-2">Daily limit (UTC)<Input type="number" name="cap" className="w-20" required min={1} max={50} defaultValue={settings.cap ?? 5} onChange={() => { if (hosted) setAccepted(""); }} /></label>
            </div>
            {!hosted && <><div className="flex flex-wrap items-center justify-between gap-2">Minimum severity to post
              <SelectField label="Minimum severity to post" value={threshold ?? settings.threshold ?? "medium"} onChange={setThreshold} options={thresholds} />
            </div>
            <label className="flex items-start gap-2"><input type="checkbox" name="investigate" className="mt-1" defaultChecked={settings.investigate} />
              Also post findings that need investigation</label></>}
            <label className="grid min-w-0 gap-1">Review instructions<textarea aria-label="Review instructions" rows={2} className="min-w-0 rounded-xl border border-border bg-background p-3" name="instructions" maxLength={1600} defaultValue={settings.instructions} /></label>
            <details data-setting="PR filters">
              <summary className="cursor-pointer">PR filters</summary>
              <div className="mt-3 grid gap-2">
                <p className="text-xs text-muted-foreground">Carbon skips drafts and bots.</p>
                {([["base", "Only this base branch"], ["authors", "Skip authors"], ["labels", "Skip labels"], ["ignore", "Skip titles containing"], ["paths", "Ignore path prefixes"]] as const).map(([name, label]) =>
                  <label key={name} className="grid gap-1">{label}<Input name={name} maxLength={240} placeholder={name === "base" ? "All branches" : "Comma-separated values"} defaultValue={settings[name]} /></label>)}
              </div>
            </details>
            <p className="text-xs text-muted-foreground">{expectedSetup !== undefined && `Setup v${expectedSetup} · `}Reviews don’t run project setup scripts or PR code. Carbon won’t approve or block merges.</p>
            {!connected(selected) ? hosted ? <p>Check the GitHub and Anthropic connections in My account.</p> :
              <Button variant="outline" size="sm" type="button" onClick={() => openCloudSettings.emit("accounts")}>Connect GitHub and a model</Button> :
              enabled && <label className="flex items-start gap-2"><input type="checkbox" className="mt-1" name={hosted ? undefined : "publish"} required checked={consent} onChange={e => setAccepted(e.target.checked ? permission : "")} />
                {hosted ? "Use my Anthropic key and workspace minutes to review pull requests privately. GitHub access is read-only." :
                  simulated ? "Allow simulated reviews on a sample PR." : "Use my model and workspace minutes to review PRs and publish comments with my GitHub account."}</label>}
          </>}
          {(enabled || settings.enabled) && <Button className="justify-self-end" size="sm" formNoValidate={!enabled} disabled={!canSave}>{!enabled ? "Turn off" : settings.enabled ? "Save changes" : "Turn on reviews"}</Button>}
        </fieldset>
      </form>
      {canRun && <form className="grid gap-1.5" onSubmit={e => {
        e.preventDefault();
        void run(Number(new FormData(e.currentTarget).get("pr")));
      }}>
        <div className="flex flex-wrap items-center gap-2">
          <label className="mr-auto flex items-center gap-2">PR number<Input name="pr" required type="number" min={1} defaultValue={simulated ? 1 : undefined} readOnly={simulated} className="w-28" /></label>
          <Button variant="outline" size="sm" disabled={busy}>{simulated ? "Simulate review" : "Review PR"}</Button>
        </div>
        <p className="text-xs text-muted-foreground">Manual reviews and rechecks use the saved settings and count toward the daily limit of {settings.cap}.{!hosted && !simulated && " They can post to GitHub."}</p>
      </form>}
    </div>
    {error && <p role="alert" className="px-4 wrap-anywhere text-destructive">{error}</p>}
    {workflow.notice}
    <ReviewResults settings={settings} busy={busy || refresh} simulated={simulated} hosted={hosted} publicReviews={!hosted && !simulated && !unavailable}
      save={save} recheck={canRun ? run : undefined} />
  </>;
}

function ReviewResults({ settings, busy, simulated, hosted, publicReviews, save, recheck }: {
  settings: Settings; busy: boolean; simulated: boolean; hosted: boolean; publicReviews: boolean;
  save: (data: object) => Promise<boolean>; recheck?: (pr: number) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const { history, findings = [] } = settings;
  const visible = expanded ? history : history.filter((r, i) => i < 3 || active(r));
  return <>
    <header className="mt-3 flex items-center justify-between gap-2" data-setting="Review history">
      <h2>Review history</h2>
      <Button variant="ghost" size="sm" disabled={busy} onClick={() => save({})}>Refresh</Button>
    </header>
    <div className="settings-card settings-rows">
      {!history.length && <p className="text-muted-foreground">No reviews yet.</p>}
      {visible.map((r, i) => {
        const latest = history.find(item => item.pr === r.pr) === r;
        const c = r.coverage;
        return <div key={r.id ?? i} className="grid min-w-0 gap-1 wrap-anywhere">
          <div className="flex flex-wrap items-center gap-2">
            <span className="mr-auto font-medium">#{r.pr} · {r.state}{!latest && " · Older run"}</span>
            {publicReviews && r.state !== "Simulated" && r.url?.startsWith("https://github.com/") && <Button size="xs" variant="outline" onClick={() => external(r.url!)}>View on GitHub</Button>}
            {recheck && latest && !active(r) && <Button size="xs" variant="outline" disabled={busy} onClick={() => recheck(r.pr)}>Recheck #{r.pr}</Button>}
          </div>
          <p className="text-xs text-muted-foreground">{new Date(r.started * 1000).toLocaleString()} · <code>{r.sha.slice(0, 7)}</code>{c?.mergeBase && <> · Merge base <code>{c.mergeBase.slice(0, 7)}</code></>}</p>
          {c && <>
            <p className="tabular-nums">{c.reviewed}/{c.total} files reviewed · {c.completed}/{c.passes} passes{(c.incomplete || (!active(r) && c.completed < c.passes)) && " · Incomplete coverage"}</p>
            {!!c.skipped.length && <details>
              <summary className="cursor-pointer text-muted-foreground">Skipped files ({c.skipped.length})</summary>
              <ul className="mt-1 grid gap-1 text-xs">{c.skipped.map(({ path, reason }, index) => <li key={index}><code>{path}</code> · {reason}</li>)}</ul>
            </details>}
          </>}
        </div>;
      })}
      {(expanded || visible.length < history.length) && <div>
        <Button variant="ghost" size="sm" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? "Show fewer reviews" : `Show all ${history.length} reviews`}
        </Button>
      </div>}
    </div>
    <header className="mt-3">
      <h2>Latest findings</h2>
      <p className="text-xs text-muted-foreground">Triage stays in Carbon.{!hosted && " Changing status doesn’t edit GitHub comments."}</p>
    </header>
    <div className="settings-card settings-rows">
      {!findings.length && <p className="text-muted-foreground">No findings recorded.</p>}
      {findings.map(f => {
        const latest = history.find(r => r.pr === f.pr);
        const outdated = latest && (latest.sha !== f.sha || latest.state === "Superseded");
        return <article key={f.id} className="grid min-w-0 gap-1.5 wrap-anywhere">
          <div className="flex flex-wrap items-center gap-2">
            <span className="mr-auto font-medium">#{f.pr} · <span className="capitalize">{f.severity}</span> {f.category} · {f.confidence === "confirmed" ? "Confirmed" : "Investigate"}</span>
            <SelectField label={`Status for #${f.pr} ${f.path}:${f.line}`} size="sm" disabled={busy} value={f.status} options={statuses} onChange={status => void save({ finding: f.id, status })} />
          </div>
          <p className="text-xs text-muted-foreground"><code>{f.path}:{f.line}</code> ({f.side === "LEFT" ? "old" : "new"}) · {f.sha.slice(0, 7)}{outdated && " · Outdated"} · {hosted ? "Private" : simulated ? "Simulated" : f.unconfirmed ? "Publication unconfirmed" : f.posted ? "Posted to GitHub" : "Carbon only"}</p>
          <p className="select-text whitespace-pre-wrap">{f.body}</p>
        </article>;
      })}
    </div>
  </>;
}
