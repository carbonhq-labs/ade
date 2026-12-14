import { useCallback, useEffect, useState, type ReactNode } from "react";
import { ArrowLeft, ArrowRight } from "lucide-react";
import SignIn from "@/components/cloud/SignIn";
import Connections from "@/components/cloud/Connections";
import Workspace from "@/components/cloud/Workspace";
import WorkspaceSetup from "@/components/cloud/WorkspaceSetup";
import { SelectField } from "@/components/ui/select-field";
import { useCloud } from "@/components/cloud/useCloud";
import { Button } from "@/components/ui/button";
import { TooltipProvider } from "@/components/ui/tooltip";
import { readLocalStorage, useLocalStorage, writeLocalStorage } from "@/hooks/useLocalStorage";
import { invoke, LOCAL } from "@/lib/transport";
import { advanceSignup, managedCloud, restoreCloudSession, useCloudAccount } from "@/lib/workspaceCloud";
import { readUserProfile, saveUserProfile, setOwnerProfile, syncOwnerProfile, type UserProfile } from "@/lib/userProfile";
import LandingMorph from "./LandingMorph";
import LocalSetup from "./LocalSetup";
import { Profile } from "./SetupFields";
import Tour, { tour, type Stop } from "./Tour";
import Welcome from "./Welcome";

const completionKey = "carbon.cloud-onboarding.complete";
const currentVersion = 2;

export default function FirstLaunch({ children }: { children: ReactNode }) {
  const { overview, signup } = useCloudAccount();
  const [localOnly, setLocalOnly] = useLocalStorage("carbon.local-only", false);
  const [started, setStarted] = useState(false);
  const [version, setVersion] = useState<number>();
  const [landing, setLanding] = useState(false);
  useEffect(() => {
    let live = true;
    const cached = readLocalStorage<boolean | number>(completionKey, false);
    const check = "__TAURI_INTERNALS__" in window
      ? invoke<number>("cloud_onboarding_complete", { finish: false }, LOCAL).catch(() => cached)
      : Promise.resolve(cached);
    void Promise.all([check, restoreCloudSession()]).then(([finished]) => {
      if (live) setVersion(Number(finished));
    });
    return () => { live = false; };
  }, []);
  const finish = useCallback(() => {
    advanceSignup(null);
    writeLocalStorage(completionKey, currentVersion);
    if ("__TAURI_INTERNALS__" in window) {
      void invoke("cloud_onboarding_complete", { finish: true }, LOCAL).catch(() => {});
    }
    setLanding(false);
    setVersion(currentVersion);
  }, []);
  useEffect(() => {
    if (overview && localOnly) setLocalOnly(false);
    if (managedCloud && !overview && !localOnly) setLanding(false);
  }, [overview, localOnly, setLocalOnly]);
  if (version === undefined) return null;
  if (!version && !started) return <Screen><Intro start={() => setStarted(true)} /></Screen>;
  if (managedCloud && !overview && !localOnly) return <Screen><SignIn skip={() => setLocalOnly(true)} /></Screen>;
  if (overview && signup === "plans") return <Screen><WorkspaceSetup onFree={() => advanceSignup("setup")} /></Screen>;
  const complete = !signup && version >= currentVersion;
  return <>
    {(complete || landing) && <div className={landing ? "task-landing fixed inset-0 opacity-0" : "contents"} inert={landing}>{children}</div>}
    {!complete && <Onboarding catchUp={!signup && version === 1} finish={finish} landing={landing}
      back={() => managedCloud ? setLocalOnly(false) : setStarted(false)}
      land={() => window.matchMedia("(prefers-reduced-motion: reduce)").matches || !("__TAURI_INTERNALS__" in window)
        ? finish() : setLanding(true)} />}
    {landing && <LandingMorph done={finish} />}
  </>;
}

function Screen({ children, landing = false }: { children: ReactNode; landing?: boolean }) {
  return <TooltipProvider><main inert={landing} className="first-run grid h-dvh overflow-y-auto bg-background px-5 pt-20 pb-12 text-foreground text-ui">
    <div data-tauri-drag-region="deep" className="fixed inset-x-0 top-0 z-10 h-10" />
    <div className="m-auto w-full max-w-[800px] min-w-0">{children}</div>
  </main></TooltipProvider>;
}

function Intro({ start }: { start: () => void }) {
  const [intro, setIntro] = useState(() => !window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  const settle = useCallback(() => setIntro(false), []);
  return <>
    <Welcome intro={intro} settle={settle} start={start} />
    {intro && <Button variant="ghost" size="sm" className="fixed right-5 bottom-5" onClick={settle}>Skip intro</Button>}
  </>;
}

type Stage = "auth" | "profile" | "tour" | "cloud" | "local";

function Onboarding({ finish, catchUp, landing, land, back }: {
  finish: () => void; catchUp: boolean; landing: boolean; land: () => void; back: () => void;
}) {
  const [stage, setStage] = useState<Stage>("profile");
  const { overview, plan } = useCloudAccount();
  const cloud = !!plan && !catchUp;
  const [stop, setStop] = useState<Stop>(tour[0].name);
  const index = tour.findIndex(item => item.name === stop);
  const afterTour = () => setStage(cloud ? "cloud" : "local");
  const next = tour[index + 1];
  return <Screen landing={landing}>
    {catchUp && <Button className="fixed top-11 right-5 z-10" size="sm" variant="ghost" onClick={finish}>Skip onboarding</Button>}
    {stage === "auth" && <SignIn next={() => setStage("profile")} />}
    {stage === "profile" && <ProfileStep next={() => { setStop(tour[0].name); setStage("tour"); }}
      back={catchUp ? undefined : overview ? () => setStage("auth") : back} />}
    {stage === "tour" && <div className="text-center">
      <Button className="fixed top-11 left-5" variant="ghost" size="sm"
        onClick={() => index ? setStop(tour[index - 1].name) : setStage("profile")}><ArrowLeft />Back</Button>
      <Tour name={stop} jump={setStop} />
      <div className="mt-7 flex justify-center gap-2">
        {next && <Button variant="ghost" onClick={afterTour}>Skip tour</Button>}
        <Button onClick={() => next ? setStop(next.name) : afterTour()}>
          {next ? "Next" : cloud ? "Set up Cloud" : "Set up agents"}<ArrowRight />
        </Button>
      </div>
    </div>}
    {stage === "cloud" && cloud && <CloudSetup finish={() => setStage("local")} backToTour={() => setStage("tour")} />}
    {(stage === "local" || (stage === "cloud" && !cloud)) && <LocalSetup back={() => setStage(cloud ? "cloud" : "tour")} finish={land} skip={catchUp ? undefined : finish} />}
  </Screen>;
}

function ProfileStep({ next, back }: { next: () => void; back?: () => void }) {
  const { overview } = useCloudAccount();
  const native = "__TAURI_INTERNALS__" in window;
  const [profile, setProfile] = useState<UserProfile | null>(() => native ? null : readUserProfile());
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!native) return;
    let live = true;
    void syncOwnerProfile().then(({ profile }) => {
      if (live) setProfile(profile);
    }, () => {
      if (live) setError("Couldn’t load your profile. You can set it up later in Settings.");
    });
    return () => { live = false; };
  }, [native]);
  const [draft, setDraft] = useState<UserProfile>();
  const value = draft ?? (profile && { ...profile, name: profile.name || overview?.user.name || "" });
  const disabled = loading || saving;
  async function submit() {
    if (!value?.name.trim() || disabled) return;
    setSaving(true);
    try {
      const updated = { ...value, name: value.name.trim() };
      const saved = native ? await setOwnerProfile(updated) : updated;
      if (!saveUserProfile(saved) && !native) throw new Error("Couldn’t save your profile.");
      next();
    } catch (reason) {
      setError(String(reason));
      setSaving(false);
    }
  }
  return <form className="text-center" onSubmit={e => { e.preventDefault(); void submit(); }}>
    {back && <Button className="fixed top-11 left-5" type="button" disabled={disabled} variant="ghost" size="sm" onClick={back}><ArrowLeft />Back</Button>}
    <fieldset disabled={saving} className="onboarding-step">
      {value ? <Profile profile={value} change={setDraft} loading={loading} setLoading={setLoading} />
        : !error && <p role="status">Loading your profile…</p>}
      {error && <p role="alert" className="mt-3 text-destructive">{error}</p>}
      <div className="mt-7 flex justify-center gap-2">
        <Button type="button" variant="ghost" disabled={disabled} onClick={next}>Skip for now</Button>
        <Button type="submit" disabled={!value?.name.trim() || disabled}>Continue<ArrowRight /></Button>
      </div>
    </fieldset>
  </form>;
}

function CloudSetup({ finish, backToTour }: { finish: () => void; backToTour: () => void }) {
  const { overview, w, plan, busy, error, setError, setSelected, run, refresh, logout } = useCloud();
  const [step, setStep] = useState<"Connections" | "Members" | "Projects">("Connections");
  if (!overview || !w || !plan) return null;
  const steps = w.owner ? ["Connections", "Members", "Projects"] : ["Connections", "Projects"];
  const back = () => {
    setError("");
    if (step === "Connections") backToTour();
    else setStep(step === "Projects" && w.owner ? "Members" : "Connections");
  };
  const last = step === "Projects";
  const next = () => {
    setError("");
    if (last) finish();
    else setStep(step === "Connections" && w.owner ? "Members" : "Projects");
  };
  return <>
    <Button className="fixed top-11 left-5" disabled={busy} variant="ghost" size="sm" onClick={back}><ArrowLeft />Back</Button>
    <Button className="fixed top-11 right-5" disabled={busy} size="sm" variant="ghost" onClick={() => run(logout)}>Log out</Button>
    <fieldset disabled={busy} className="onboarding-step mx-auto min-w-0 max-w-xl">
      <header className="mb-5 flex flex-wrap items-center justify-between gap-2">
        {overview.workspaces.filter(x => x.plan).length > 1 ? <SelectField size="sm" label="Workspace" value={w.id}
          options={overview.workspaces.filter(x => x.plan).map(x => ({ value: x.id, label: x.name }))}
          onChange={id => { setSelected(id); setStep("Connections"); }} /> : <span className="truncate font-medium">{w.name}</span>}
        <span className="text-xs text-muted-foreground">{plan.name} · Step {steps.indexOf(step) + 1} of {steps.length}</span>
      </header>
      {step === "Connections" ? <Connections overview={overview} refresh={refresh} run={run} /> : <>
        <h1 className="text-xl font-medium">{last ? "Add a project" : "Invite your team"}</h1>
        <p className="mt-1 text-muted-foreground">{last ? "Start empty or link a GitHub repository, then choose who has access." : "Create a separate code for each teammate. Your plan includes unlimited members."}</p>
        <Workspace key={w.id + step} section={step} w={w} overview={overview} plan={plan} launch={{ onboarding: true }} run={run}
          refresh={refresh} connect={() => setStep("Connections")} />
      </>}
      {step === "Connections" && overview.compute !== false && <p className="mt-3 text-xs text-muted-foreground">
        Connect a model to run tasks in Cloud. You can do this later in Settings → Accounts.
      </p>}
      <footer className="mt-6 flex items-center justify-end gap-2">
        {!last && <Button variant="ghost" onClick={finish}>Skip Cloud setup</Button>}
        <Button onClick={next}>{last ? "Set up this computer" : "Continue"}<ArrowRight /></Button>
      </footer>
    </fieldset>
    {error && <p role="alert" className="mx-auto mt-3 max-w-md text-center text-destructive">{error}</p>}
  </>;
}
