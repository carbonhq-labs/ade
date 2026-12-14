import { lazy, Suspense, useState } from "react";
import { ArrowLeft, ArrowRight, Check, FolderOpen, Server } from "lucide-react";
import AgentIcon from "@/components/AgentIcon";
import AttachProjectDialog from "@/components/composer/AttachProjectDialog";
import { AGENT_NAMES, AGENT_ORDER } from "@/components/settings/agentConfig";
import { SettingsHeaderSlot } from "@/components/settings/headerAction";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { forgetAgentAvailability, useAgentAvailability } from "@/hooks/useAgentAvailability";
import { useComposerPrefs } from "@/hooks/useComposerPrefs";
import { setAgentEnabled } from "@/hooks/useEnabledAgents";
import { supportsAgent } from "@/lib/agentPlatform";
import { LOCAL_MACHINE_LOWER } from "@/lib/platform";
import { lastSelected } from "@/lib/projectMachines";
import { invoke, LOCAL } from "@/lib/transport";
import type { Harness, Project } from "@/types/events";
import { Choice, Heading } from "./SetupFields";

const AccountsSettings = lazy(() => import("@/components/settings/AccountsSettings"));
const AddServer = lazy(async () => ({ default: (await import("@/components/settings/ServersSettings")).AddServer }));

function AccountDialog({ agent, close }: { agent: Harness; close: () => void }) {
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  return <Dialog open onOpenChange={open => { if (!open) close(); }}>
    <DialogContent aria-describedby={undefined} className="max-h-[90dvh] overflow-y-auto text-ui">
      <div className="flex items-center justify-between gap-2 pr-6">
        <DialogTitle>Set up {AGENT_NAMES[agent]}</DialogTitle>
        <div ref={setSlot} />
      </div>
      <SettingsHeaderSlot.Provider value={slot}>
        <AccountsSettings cwd="" only={LOCAL} focusAgent={agent} />
      </SettingsHeaderSlot.Provider>
    </DialogContent>
  </Dialog>;
}

const steps = ["Agents", "Default", "Project", "Server"] as const;

export default function LocalSetup({ back, finish, skip }: { back: () => void; finish: () => void; skip?: () => void }) {
  const native = "__TAURI_INTERNALS__" in window;
  const [index, setIndex] = useState(0);
  const step = steps[index];
  const [prefs, setPrefs] = useComposerPrefs();
  const [chosen, setChosen] = useState<Harness>();
  const [editing, setEditing] = useState<Harness>();
  const availability = useAgentAvailability(LOCAL);
  const agents = AGENT_ORDER.filter(id => supportsAgent(id));
  const installed = agents.filter(id => availability?.some(item => item.harness === id && item.available));
  const choices = native && availability ? installed : agents;
  const selected = choices.find(id => id === (chosen ?? prefs.harness));
  const [projects, setProjects] = useState<Project[]>();
  const [attached, setAttached] = useState<Project | null>(null);
  const [adding, setAdding] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const go = (to: number) => {
    setError("");
    if (to < 0) back();
    else if (to >= steps.length) finish();
    else setIndex(to);
  };
  async function attach() {
    setLoading(true);
    setError("");
    try {
      setProjects(await invoke<Project[]>("list_projects", {}, LOCAL));
    } catch (reason) {
      setError(String(reason));
    } finally {
      setLoading(false);
    }
  }

  return <>
    <Button className="fixed top-11 left-5" variant="ghost" size="sm" disabled={loading} onClick={() => go(index - 1)}><ArrowLeft />Back</Button>
    <form key={step} aria-label={step} className="mx-auto max-w-[700px] text-center" onSubmit={event => {
      event.preventDefault();
      if (step === "Default" && chosen && native && choices.includes(chosen)) {
        setAgentEnabled(chosen, true);
        setPrefs({ harness: chosen });
      }
      go(index + 1);
    }}>
      <div className="onboarding-step" aria-live="polite">
        {step === "Agents" && <>
          <Heading title="Set up your agents">Use your own accounts and keys on {LOCAL_MACHINE_LOWER}.</Heading>
          <div className="mx-auto grid max-w-[620px] grid-cols-3 gap-x-1 gap-y-7 sm:grid-cols-6">
            {agents.map(id => <div key={id} className="flex flex-col items-center gap-3 whitespace-nowrap text-[13px]">
              <AgentIcon harness={id} brand className="size-8" />{AGENT_NAMES[id]}
              <Button type="button" size="sm" variant="secondary" disabled={!native}
                aria-label={`Set up ${AGENT_NAMES[id]}`} onClick={() => setEditing(id)}>
                {installed.includes(id) ? "Accounts" : "Set up"}
              </Button>
            </div>)}
          </div>
        </>}
        {step === "Default" && <>
          {selected && <AgentIcon key={selected} harness={selected} brand className="onboarding-step mx-auto mb-7 size-20" />}
          <Heading title="Choose an agent">Choose your default for new tasks. You can switch agents at any time.</Heading>
          <div className="flex flex-wrap justify-center gap-2">
            {choices.map(id => <Choice key={id} selected={id === selected} pick={() => setChosen(id)}>
              <AgentIcon harness={id} brand className="size-5" />{AGENT_NAMES[id]}
            </Choice>)}
            {!choices.length && <p>No agents installed yet. Go back to set one up or continue for now.</p>}
          </div>
        </>}
        {step === "Project" && <>
          <FolderOpen className="mx-auto mb-6 size-14" strokeWidth={1.3} />
          <Heading title="Attach a project">Choose a local folder or clone a GitHub repository. It stays private on {LOCAL_MACHINE_LOWER}.</Heading>
          {attached && <p role="status" className="mb-3 truncate">{attached.name} attached</p>}
          <Button type="button" variant="outline" disabled={!native || loading} onClick={() => void attach()}>
            <FolderOpen />Choose project
          </Button>
        </>}
        {step === "Server" && <>
          <Server className="mx-auto mb-6 size-14" strokeWidth={1.4} />
          <Heading title="Set up a server">Run tasks on another machine over SSH, or skip this step to work locally.</Heading>
          <Button type="button" variant="outline" disabled={!native} onClick={() => setAdding(true)}><Server />Add server</Button>
        </>}
        {error && <p role="alert" className="mt-4 text-destructive">{error}</p>}
        {!native && <p className="mt-6 text-xs text-muted-foreground">Preview only. Local setup is available in the desktop app.</p>}
      </div>
      <div className="mt-7 flex justify-center gap-2">
        {step === "Agents" && skip && <Button type="button" variant="ghost" onClick={skip}>Skip local setup</Button>}
        {step === "Default" && chosen && <Button type="button" variant="ghost" onClick={() => { setChosen(undefined); go(index + 1); }}>Skip for now</Button>}
        <Button type="submit" disabled={loading}>{step === "Server" ? <>Finish setup<Check /></>
          : step === "Project" && !attached ? <>Skip for now<ArrowRight /></> : <>Continue<ArrowRight /></>}</Button>
      </div>
    </form>
    <Suspense fallback={<p role="status" className="mt-4 text-center">Opening…</p>}>
      {editing && <AccountDialog agent={editing} close={() => { setEditing(undefined); forgetAgentAvailability(); }} />}
      {projects && <AttachProjectDialog open localOnly initialServer={LOCAL} projects={projects} onClose={() => setProjects(undefined)}
        onAttached={(_, list) => { setAttached(lastSelected(list)); setProjects(undefined); }} />}
      {adding && <AddServer onClose={() => setAdding(false)} />}
    </Suspense>
  </>;
}
