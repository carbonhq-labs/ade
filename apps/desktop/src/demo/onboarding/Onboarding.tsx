import { useCallback, useLayoutEffect, useState, type ReactNode } from "react";
import { ArrowLeft, ArrowRight, Check, ChevronDown, Folder, FolderOpen, GitBranch, Palette, RotateCcw, Server } from "lucide-react";

import AgentIcon from "@/components/AgentIcon";
import CarbonIcon from "@/components/CarbonIcon";
import ChatInput from "@/components/ChatInput";
import ProfileAvatar from "@/components/profile/ProfileAvatar";
import { AGENT_NAMES, AGENT_ORDER } from "@/components/settings/agentConfig";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import DemoThemeBar from "@/demo/ThemeBar";
import { focusComposerOnMount } from "@/lib/composerFocus";
import { pathBasename } from "@/lib/paths";
import { LOCAL_MACHINE } from "@/lib/platform";
import { PROJECT_IMAGE_TYPES, readSquareImage } from "@/lib/projectAppearance";
import { MAX_PROFILE_NAME_LENGTH, type UserProfile } from "@/lib/userProfile";
import type { Harness, Project } from "@/types/events";
import LandingMorph from "./LandingMorph";
import TaskLanding from "./TaskLanding";
import Tour, { tour, type Stop } from "./Tour";
import Welcome from "./Welcome";

const steps = ["Welcome", "Profile", ...tour.map(stop => stop.name), "Setup", "Choose", "Project", "Server", "New Task"] as const;
type Step = typeof steps[number];
const repositories = ["atlas", "studio", "handbook"];

function Heading({ title, children }: { title: string; children: ReactNode }) {
  return <header className="mb-9">
    <h1 className="text-[clamp(32px,5vw,46px)] leading-tight font-medium tracking-[-.045em]">{title}</h1>
    <p className="mx-auto mt-3 max-w-[410px] text-base leading-6 text-balance text-muted-foreground">{children}</p>
  </header>;
}

function Choice({ selected, pick, children }: { selected: boolean; pick: () => void; children: ReactNode }) {
  return <Button type="button" variant="outline" aria-pressed={selected} onClick={pick}
    className="h-9 justify-center gap-2 px-4 font-normal aria-pressed:border-foreground/50 aria-pressed:bg-foreground/10">
    {children}
    {selected && <Check className="size-3.5" />}
  </Button>;
}

function Profile({ profile, change, loading, setLoading }: {
  profile: UserProfile; change: (next: UserProfile) => void; loading: boolean; setLoading: (loading: boolean) => void;
}) {
  const [error, setError] = useState("");
  async function photo(file: File) {
    setLoading(true);
    setError("");
    try {
      change({ ...profile, avatar: await readSquareImage(file, 256) });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not open this photo.");
    } finally {
      setLoading(false);
    }
  }
  return <>
    <Heading title="Set up your profile">This is how you’ll appear on Board.</Heading>
    <ProfileAvatar {...profile} size={100} className="mx-auto ring-1 ring-border ring-offset-8 ring-offset-background" />
    <div className="mt-5 mb-6 flex items-center justify-center gap-2">
      <label className="cursor-pointer rounded-full px-3 py-1 text-[13px] hover:bg-muted focus-within:ring-2">
        {loading ? "Opening photo…" : profile.avatar ? "Change photo" : "Choose photo"}
        <input type="file" className="sr-only" accept={PROJECT_IMAGE_TYPES} disabled={loading} onChange={event => {
          const file = event.target.files?.[0];
          if (file) void photo(file);
          event.target.value = "";
        }} />
      </label>
      {profile.avatar && <Button type="button" variant="ghost" size="sm" disabled={loading}
        onClick={() => { change({ ...profile, avatar: null }); setError(""); }}>Remove</Button>}
    </div>
    {error && <p role="alert" className="mb-3 text-sm text-destructive">{error}</p>}
    <label className="mx-auto block max-w-xs text-left text-sm">Display name
      <Input autoFocus required autoComplete="name" disabled={loading} maxLength={MAX_PROFILE_NAME_LENGTH}
        className="mt-2 h-10 rounded-xl" placeholder="Your name" value={profile.name}
        onChange={event => change({ ...profile, name: event.target.value })} />
    </label>
  </>;
}

export default function Onboarding() {
  const [step, setStep] = useState<Step>("Welcome");
  const [intro, setIntro] = useState(() => !matchMedia("(prefers-reduced-motion: reduce)").matches);
  const [profile, setProfile] = useState<UserProfile>({ name: "", avatar: null });
  const [loading, setLoading] = useState(false);
  const [ready, setReady] = useState<Harness[]>(["claude_code", "codex"]);
  const [agent, setAgent] = useState<Harness>("codex");
  const [repo, setRepo] = useState<string | null>(repositories[0]);
  const [folder, setFolder] = useState("~/Projects/atlas");
  const [host, setHost] = useState("dev@studio.local");
  const [morphing, setMorphing] = useState(false);
  const [remote, setRemote] = useState(false);
  const [lastStop, setLastStop] = useState<Stop>("Atoms");
  const [sent, setSent] = useState("");
  const [palette, setPalette] = useState(false);
  const [editingProfile, setEditingProfile] = useState(false);
  const [attached, setAttached] = useState<Project | null>(null);
  const path = repo ? `~/Projects/${repo}` : folder.trim().replace(/[\\/]+$/, "");
  const project = attached ?? {
    name: pathBasename(path), path, folders: [], icon: null, color: null, pinned: false, space: null, lastSelected: "", remote: null,
  };
  const stop = tour.find(item => item.name === step);
  const disabled = loading || (step === "Profile" && !profile.name.trim()) || (step === "Project" && !pathBasename(path))
    || (step === "Server" && !/^([\w.-]+@)?[\w.-]+(:\d+)?$/.test(host.trim()));
  const forward = step === "Atoms" ? "Set up agents" : stop ? "Next" : step === "Project" ? "Attach project"
    : step === "Server" ? "Connect" : editingProfile ? "Done" : "Continue";

  const land = useCallback(() => {
    setMorphing(false);
    setStep("New Task");
  }, []);

  useLayoutEffect(() => {
    if (step === "New Task") focusComposerOnMount();
  }, [step]);

  function finish(connect: boolean) {
    setRemote(connect);
    setPalette(false);
    if (step === "Server" && !matchMedia("(prefers-reduced-motion: reduce)").matches) setMorphing(true);
    else land();
  }

  function next() {
    if (disabled || morphing) return;
    if (editingProfile) {
      setEditingProfile(false);
      return finish(remote);
    }
    if (step === "Project" && attached?.path !== path) setAttached(null);
    if (step === "Server") return finish(true);
    if (step === "Atoms") setLastStop(step);
    setStep(steps[steps.indexOf(step) + 1]);
  }

  function content() {
    switch (step) {
      case "Profile":
        return <Profile profile={profile} change={setProfile} loading={loading} setLoading={setLoading} />;
      case "Setup":
        return <>
          <Heading title="Set up your agents">Choose which agents you’d like to use in Carbon.</Heading>
          <div className="mx-auto grid max-w-[620px] grid-cols-3 gap-x-1 gap-y-7 text-sm sm:grid-cols-6">
            {AGENT_ORDER.map(id => (
              <div key={id} className="flex flex-col items-center gap-3 whitespace-nowrap text-[13px]">
                <AgentIcon harness={id} brand className="size-8" />{AGENT_NAMES[id]}
                {ready.includes(id)
                  ? <span className="flex h-7 items-center gap-1 text-xs text-accent-add"><Check size={14} />Ready</span>
                  : <Button type="button" size="sm" variant="secondary"
                      aria-label={`Set up ${AGENT_NAMES[id]}`} onClick={() => setReady([...ready, id])}>Set up</Button>}
              </div>
            ))}
          </div>
          <p className="mt-8 text-xs text-muted-foreground">Demo only. No software will be installed.</p>
        </>;
      case "Choose":
        return <>
          <div className="mb-7 flex justify-center" key={agent}><AgentIcon harness={agent} brand className="onboarding-step size-20" /></div>
          <Heading title="Choose an agent">You can switch agents with each new task.</Heading>
          <div className="flex flex-wrap justify-center gap-2">
            {ready.map(id => <Choice key={id} selected={id === agent} pick={() => setAgent(id)}>
              <AgentIcon harness={id} brand className="size-5" />{AGENT_NAMES[id]}
            </Choice>)}
          </div>
        </>;
      case "Project":
        return <>
          <FolderOpen className="mx-auto mb-6 size-14" strokeWidth={1.3} />
          <Heading title="Attach a project">Choose a folder or a sample GitHub repository for {AGENT_NAMES[agent]}.</Heading>
          <Choice selected={repo === null} pick={() => setRepo(null)}><FolderOpen />Local folder</Choice>
          {repo === null && <Input autoFocus className="mx-auto mt-3 h-10 max-w-xs" aria-label="Folder path" placeholder="~/Projects/atlas"
            value={folder} onChange={event => setFolder(event.target.value)} />}
          <div className="mt-6 mb-3 text-sm text-muted-foreground">GitHub</div>
          <div className="flex flex-wrap justify-center gap-2">
            {repositories.map(name => <Choice key={name} selected={repo === name} pick={() => setRepo(name)}>
              <GitBranch />{name}
            </Choice>)}
          </div>
        </>;
      case "Server":
        return <>
          <Server className="mx-auto mb-6 size-14" strokeWidth={1.4} />
          <Heading title="Set up a server">Run tasks on another machine over SSH, or skip this step to work locally.</Heading>
          <label className="mx-auto block max-w-xs text-left text-sm">SSH destination
            <Input className="mt-2 h-10" value={host} placeholder="dev@studio.local" autoComplete="off" spellCheck={false}
              onChange={event => setHost(event.target.value)} />
          </label>
          <p className="mt-3 text-xs text-muted-foreground">Demo only. No connection will be made.</p>
        </>;
      case "Welcome":
      case "New Task":
        return null;
      default:
        return <Tour name={step} jump={setStep} />;
    }
  }

  return (
    <main className={step === "New Task" ? "first-run h-dvh text-foreground" : "first-run grid min-h-dvh place-items-center bg-background px-4 py-16 text-foreground"}>
      {(step === "New Task" || morphing) && (
        <div className={morphing ? "task-landing fixed inset-0 opacity-0" : "task-landing h-full"} inert={morphing}>
          <TaskLanding profile={profile} project={project} changeProject={setAttached}
            onProfile={() => { setEditingProfile(true); setStep("Profile"); }} onSettings={() => setPalette(true)}
            onRemove={() => { setAttached(null); setRepo(null); setFolder(""); setStep("Project"); }}>
            <ChatInput isNewTask onSend={setSent}
              heading={<div className="mb-8 flex flex-col items-center gap-5">
                <CarbonIcon className="size-10 text-muted-foreground/70" />
                <h1 className="text-center text-[22px] tracking-tight [overflow-wrap:anywhere]">What should we build in {project.name}?</h1>
              </div>}
              toolbar={<div className="flex min-w-0 flex-wrap gap-1">
                <Button size="sm" variant="ghost" onClick={() => setStep("Choose")}><AgentIcon harness={agent} />{AGENT_NAMES[agent]}<ChevronDown /></Button>
                <Button size="sm" variant="ghost" className="max-w-full" onClick={() => setStep("Project")}><Folder /><span className="truncate">{project.name}</span><ChevronDown /></Button>
                <Button size="sm" variant="ghost" className="max-w-full" onClick={() => setStep("Server")}><Server /><span className="truncate">{remote ? host.trim() : LOCAL_MACHINE}</span><ChevronDown /></Button>
              </div>} />
            <p role="status" className="mx-auto max-w-lg truncate text-center text-xs text-muted-foreground">
              {sent ? `Demo task · ${sent}` : "Demo only. Tasks stay on this page."}
            </p>
          </TaskLanding>
        </div>
      )}
      {step === "Welcome" ? <Welcome intro={intro} settle={() => setIntro(false)} start={next} />
        : step !== "New Task" && (
          <form inert={morphing} key={stop ? "tour" : step} aria-label={step} onSubmit={event => { event.preventDefault(); next(); }}
            className="w-full min-w-0 max-w-[700px] text-center">
            <div className="onboarding-step" aria-live="polite">{content()}</div>
            <div className="mt-7 flex justify-center gap-2">
              {!editingProfile && <Button className="absolute top-5 left-5 text-muted-foreground" size="sm" type="button" variant="ghost" disabled={loading}
                onClick={() => setStep(step === "Setup" ? lastStop : steps[steps.indexOf(step) - 1])}><ArrowLeft />Back</Button>}
              {stop && step !== "Atoms" && <Button type="button" variant="ghost" size="sm" className="absolute top-5 right-5 text-muted-foreground"
                onClick={() => { setLastStop(stop.name); setStep("Setup"); }}>Skip tour</Button>}
              {step === "Server" && <Button type="button" variant="secondary" className="h-8 px-4 text-[13px]" onClick={() => finish(false)}>Skip for now</Button>}
              <Button disabled={disabled} className="h-8 gap-2 px-4 text-[13px]" type="submit">{forward}<ArrowRight /></Button>
            </div>
          </form>
        )}
      {morphing && <LandingMorph done={land} />}
      <div className="demo-tools fixed right-3 bottom-3 z-40 flex gap-1 text-muted-foreground" data-intro={intro} inert={morphing}>
        <Button size="sm" variant="ghost" aria-pressed={palette} onClick={() => setPalette(!palette)}><Palette />Theme</Button>
        <Button size="sm" variant="ghost" disabled={loading} onClick={() => location.reload()}><RotateCcw />Replay</Button>
      </div>
      {palette && <DemoThemeBar />}
    </main>
  );
}
