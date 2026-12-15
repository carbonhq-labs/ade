import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select-field";
import { useSetupReview } from "@/components/cloud/SetupReview";
import { openCloudSettings, external, request, type Workspace, type Overview } from "@/lib/workspaceCloud";

type Settings = {
  enabled?: boolean; base?: string; authors?: string; ignore?: string; paths?: string; labels?: string;
  instructions?: string; cap?: number; harness?: string; provider?: string; error?: string;
  history: { pr: number; sha: string; state: string; url?: string; started: number }[];
};

export function Reviews({ w, overview }: { w: Workspace; overview: Overview }) {
  const projects = w.projects.filter(p => p.creator === overview.user.id && p.repo && !p.archived);
  const [selected, select] = useState("");
  const project = projects.find(p => p.id === selected) ?? projects[0];
  return <section className="settings-section" data-setting="Automatic reviews">
    <h2>Automatic reviews</h2>
    <div className="settings-card settings-rows">
      {!project ? <div className="flex items-center justify-between gap-2"><p>Add a GitHub project to start reviewing pull requests.</p>
        <Button size="sm" onClick={() => openCloudSettings.emit("workspaceProjects")}>Add project</Button></div> : <>
        <div className="flex items-center justify-between gap-2">Repository
          <SelectField label="Repository" roundedMenu value={project.id} onChange={select}
            options={projects.map(p => ({ value: p.id, label: p.repo }))} /></div>
        <ReviewForm key={project.id} w={w} project={project.id} overview={overview} />
      </>}
    </div>
  </section>;
}

function ReviewForm({ w, project, overview }: { w: Workspace; project: string; overview: Overview }) {
  const workspace = w.id;
  const { review, expectedSetup } = useSetupReview(w, overview.projectSetup ? w.projects.find(p => p.id === project) : undefined, overview.user.id);
  const blocked = !!overview.projectSetup && expectedSetup === undefined;
  const [settings, setSettings] = useState<Settings>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [agent, setAgent] = useState("");
  const agents = Object.entries(overview.agents).flatMap(([harness, providers]) => providers.filter(p => overview.connections.includes(p))
    .map(p => ({ value: harness + "/" + p, label: harness.replaceAll("_", " ") + " · " + p })));
  const selected = agent || (settings?.harness ? settings.harness + "/" + settings.provider : agents[0]?.value || "");
  const connected = agents.some(a => a.value === selected) && overview.connections.includes("github");
  useEffect(() => {
    let live = true;
    request<Settings>("reviewSettings", { workspace, project }).then(data => { if (live) setSettings(data); }).catch(e => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [workspace, project]);
  async function save(data: object) {
    setBusy(true); setError("");
    try { setSettings(await request<Settings>("reviewSettings", { workspace, project, ...data })); }
    catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  }
  return <>
    {error && <p role="alert" className="text-destructive">{error}</p>}
    {settings && <>
      <div className="flex items-center gap-2">
        <span className="mr-auto">{settings.enabled ? overview.local ? "Test reviews on" : "Reviews on" : "Reviews off"}</span>
        {settings.enabled && <Button size="sm" variant="outline" disabled={busy} onClick={() => save({ enabled: false })}>Turn off</Button>}
        <Button variant="ghost" size="sm" disabled={busy} onClick={() => save({})}>Refresh</Button>
      </div>
      {settings.error && <p role="alert">{settings.error}</p>}
      <form onSubmit={e => {
        e.preventDefault();
        const data = Object.fromEntries(new FormData(e.currentTarget));
        const [harness, provider] = selected.split("/");
        if (!blocked) void save({ ...data, enabled: true, cap: Number(data.cap), publish: data.publish === "on", harness, provider, expectedSetup });
      }}>
        <fieldset disabled={busy} className="grid gap-3">
          <p className="text-muted-foreground">Review open PRs and new pushes, once per commit. Drafts and bots are skipped. Carbon checks the 100 most recently updated PRs and reviews up to 13,000 characters from the first 100 changed files.</p>
          <div className="flex flex-wrap items-center justify-between gap-2">
            {!!agents.length && <SelectField label="Review agent" value={selected} onChange={setAgent} options={agents} />}
            <label className="flex items-center gap-2">Daily limit (UTC)<Input type="number" name="cap" className="w-20" required min={1} max={50} defaultValue={settings.cap ?? 5} /></label>
          </div>
          <label className="grid gap-1">Review instructions<textarea rows={3} className="rounded-xl border border-border bg-background p-3" name="instructions" maxLength={1600} defaultValue={settings.instructions} /></label>
          <details data-setting="PR filters">
            <summary className="cursor-pointer">PR filters</summary>
            <div className="mt-3 grid gap-2">
              {([["base", "Only this base branch"], ["authors", "Skip authors"], ["labels", "Skip labels"], ["ignore", "Skip titles containing"], ["paths", "Ignore path prefixes"]] as const).map(([name, label]) =>
                <label key={name} className="grid gap-1">{label}<Input name={name} maxLength={240} placeholder={name === "base" ? "All branches" : "Comma-separated values"} defaultValue={settings[name]} /></label>)}
            </div>
          </details>
          {overview.compute === false ? <p>Publishing requires a connected Cloud worker. This preview cannot post to GitHub.</p>
            : !connected ? <Button variant="outline" size="sm" type="button" onClick={() => openCloudSettings.emit("accounts")}>Connect GitHub and a model</Button> : <>
              {review}
              <label className="flex items-start gap-2"><input className="mt-1" type="checkbox" name="publish" required />
                {overview.local ? "Run a simulated review on a sample PR. No GitHub post or model charge." : "Use my model, GitHub account and workspace minutes to publish review comments automatically. Carbon won’t approve or block merges."}</label>
              <Button className="justify-self-end" size="sm" disabled={blocked}>{settings.enabled ? "Save changes" : "Turn on reviews"}</Button>
            </>}
        </fieldset>
      </form>
      <div data-setting="Review history" className="grid gap-2"><h3>Review history</h3>
        {!settings.history.length && <p className="text-muted-foreground">No reviews yet.</p>}
        {settings.history.map(r => <div key={r.pr + r.sha} className="flex flex-wrap items-center gap-2">
          <span className="mr-auto">#{r.pr} · {r.sha.slice(0, 7)} · {new Date(r.started * 1000).toLocaleString()}</span>
          {r.url && r.url.startsWith("https://github.com/") ? <Button size="xs" variant="outline" onClick={() => external(r.url!)}>View on GitHub</Button> : r.state}
        </div>)}
      </div>
    </>}
  </>;
}
