import { useCallback, useEffect, useState, type ReactNode } from "react";
import { ArrowLeft, ArrowRight, LoaderCircle, RefreshCw, Users } from "lucide-react";
import CarbonIcon from "@/components/CarbonIcon";
import Connections from "@/components/cloud/Connections";
import Workspace from "@/components/cloud/Workspace";
import { Auth, Plans, useCloud } from "@/components/cloud/WorkspaceDialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select-field";
import { TooltipProvider } from "@/components/ui/tooltip";
import { readLocalStorage, writeLocalStorage } from "@/hooks/useLocalStorage";
import { invoke, LOCAL } from "@/lib/transport";
import { external, managedCloud, request, restoreCloudSession, useCloudAccount } from "@/lib/workspaceCloud";
import { readUserProfile, saveUserProfile, setOwnerProfile, syncOwnerProfile, type UserProfile } from "@/lib/userProfile";
import LandingMorph from "./LandingMorph";
import LocalSetup from "./LocalSetup";
import { Profile } from "./SetupFields";
import Tour, { tour, type Stop } from "./Tour";
import Welcome from "./Welcome";

const completionKey = "carbon.cloud-onboarding.complete";
const currentVersion = 2;

export default function FirstLaunch({ children }: { children: ReactNode }) {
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
    writeLocalStorage(completionKey, currentVersion);
    if ("__TAURI_INTERNALS__" in window) {
      void invoke("cloud_onboarding_complete", { finish: true }, LOCAL).catch(() => {});
    }
    setLanding(false);
    setVersion(currentVersion);
  }, []);
  if (version === undefined) return null;
  const complete = version >= currentVersion;
  return <>
    {(complete || landing) && <div className={landing ? "task-landing fixed inset-0 opacity-0" : "contents"} inert={landing}>{children}</div>}
    {!complete && <Onboarding catchUp={version === 1} finish={finish} landing={landing}
      land={() => window.matchMedia("(prefers-reduced-motion: reduce)").matches || !("__TAURI_INTERNALS__" in window)
        ? finish() : setLanding(true)} />}
    {landing && <LandingMorph done={finish} />}
  </>;
}

type Stage = "welcome" | "auth" | "profile" | "tour" | "cloud" | "local";

export function Onboarding({ finish, catchUp = false, landing = false, land = finish }: {
  finish: () => void; catchUp?: boolean; landing?: boolean; land?: () => void;
}) {
  const [intro, setIntro] = useState(() => !window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  const [stage, setStage] = useState<Stage>(catchUp ? "profile" : "welcome");
  const { hasSession } = useCloudAccount();
  const [wantsCloud, setWantsCloud] = useState(false);
  const cloud = wantsCloud && hasSession;
  const [stop, setStop] = useState<Stop>(tour[0].name);
  const settle = useCallback(() => setIntro(false), []);
  const profile = useCallback((signedIn: boolean) => {
    setWantsCloud(signedIn);
    setStage("profile");
  }, []);
  const index = tour.findIndex(item => item.name === stop);
  const afterTour = () => setStage(cloud ? "cloud" : "local");
  const next = tour[index + 1];
  return <TooltipProvider><main inert={landing} className="first-run grid h-dvh overflow-y-auto bg-background px-5 pt-20 pb-12 text-foreground text-ui">
    <div data-tauri-drag-region="deep" className="fixed inset-x-0 top-0 z-10 h-10" />
    {catchUp && <Button className="fixed top-11 right-5 z-10" size="sm" variant="ghost" onClick={finish}>Skip onboarding</Button>}
    <div className="m-auto w-full max-w-[800px] min-w-0">
      {stage === "welcome" && <>
        <Welcome intro={intro} settle={settle} start={() => setStage(managedCloud ? "auth" : "profile")} />
        {intro && <Button variant="ghost" size="sm" className="fixed right-5 bottom-5" onClick={settle}>Skip intro</Button>}
      </>}
      {stage === "auth" && <CloudSetup onAuthenticated={profile} finish={() => profile(false)} />}
      {stage === "profile" && <ProfileStep next={() => { setStop(tour[0].name); setStage("tour"); }}
        back={catchUp ? undefined : () => setStage(managedCloud ? "auth" : "welcome")} />}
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
      {stage === "cloud" && <CloudSetup finish={() => setStage("local")} backToTour={() => setStage("tour")} />}
      {stage === "local" && <LocalSetup back={() => setStage(cloud ? "cloud" : "tour")} finish={land} skip={catchUp ? undefined : finish} />}
    </div>
  </main></TooltipProvider>;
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

function CloudSetup({ finish, onAuthenticated, backToTour }: {
  finish: () => void; onAuthenticated?: (signedIn: boolean) => void; backToTour?: () => void;
}) {
  const { catalog, overview, hasSession, w, plan, pending, busy, error, setError, setSelected, setPending,
    run, refresh, checkout, enterWorkspace, logout } = useCloud();
  const [route, setRoute] = useState<"home" | "join" | "create">("home");
  const [choice, setChoice] = useState("");
  const [step, setStep] = useState<"Connections" | "Members" | "Projects">("Connections");
  const [restored, setRestored] = useState(hasSession);
  useEffect(() => {
    if (!hasSession) setRestored(false);
    if (!restored && overview && !busy) onAuthenticated?.(true);
  }, [overview, busy, onAuthenticated, restored, hasSession]);
  const joining = route === "join";
  const paid = overview && w && plan;
  const steps = w?.owner ? ["Connections", "Members", "Projects"] : ["Connections", "Projects"];
  const optional = paid && route === "home";
  const canGoBack = pending || route !== "home" || (optional && step !== "Connections");
  const back = () => {
    setError("");
    if (pending) setPending("");
    else if (route !== "home") setRoute("home");
    else setStep(step === "Projects" && w?.owner ? "Members" : "Connections");
  };
  const again = () => run(async () => {
    if (w?.owner && (pending || w.billing)) await request("sync", { workspace: w.id });
    await refresh();
  });
  const choose = (id: string) => {
    setChoice(id);
    if (w?.owner && !w.billing) run(() => checkout(w.id, id));
    else setRoute("create");
  };
  function content() {
    if (onAuthenticated && overview) return restored && <div className="text-center">
      <CarbonIcon className="mx-auto mb-4 size-12" />
      <Button onClick={() => onAuthenticated(true)}>Continue as {overview.user.name}<ArrowRight /></Button>
    </div>;
    if (!catalog) return <div className="text-center">
      {error ? <Button variant="outline" onClick={again}>Try again</Button> : <p role="status">Loading sign-in…</p>}
    </div>;
    if (!overview) return <div className="mx-auto max-w-sm">
      <CarbonIcon className="mx-auto mb-2 size-12" />
      <Auth catalog={catalog} run={run} done={refresh} />
    </div>;
    if (route !== "home") return <form className="mx-auto grid max-w-sm gap-4" onSubmit={e => {
      e.preventDefault();
      const value = String(new FormData(e.currentTarget).get("value"));
      run(async () => {
        const id = await enterWorkspace(joining, value);
        setRoute("home");
        setStep("Connections");
        if (!joining) await checkout(id, choice);
      });
    }}>
      <h1 className="text-center text-2xl font-medium tracking-tight">{joining ? "Join a workspace" : "Name your workspace"}</h1>
      <Input required autoFocus name="value" className="h-10" aria-label={joining ? "Invite code" : "Workspace name"}
        placeholder={joining ? "Paste your invite code" : "Workspace name"} />
      <Button>{joining ? "Join workspace" : "Continue to checkout"}</Button>
    </form>;
    if (pending && !plan) return <section className="mx-auto grid max-w-md justify-items-center gap-4 text-center">
      <h1 className="text-2xl font-medium tracking-tight">Finish checkout in your browser</h1>
      <p className="text-muted-foreground" role="status">We’ll continue once your subscription is active.</p>
      <div className="flex gap-2">
        <Button variant="outline" onClick={() => run(() => checkout(pending, choice))}>Reopen checkout</Button>
        <Button onClick={again}><RefreshCw />Check payment</Button>
      </div>
    </section>;
    if (!w || !plan) return <>
      {w?.billing ? <section className="grid justify-items-center gap-4">
        <h1 className="text-2xl font-medium">Renew {w.name}</h1>
        <Button onClick={() => run(async () => {
          await external((await request<{ url: string }>("portal", { workspace: w.id })).url);
        })}>Manage subscription</Button>
        <Button variant="outline" onClick={again}>Check subscription</Button>
      </section> : <Plans catalog={catalog} choose={choose} />}
      <div className="mt-6 text-center">
        <Button variant="outline" onClick={() => { setError(""); setRoute("join"); }}><Users />Join a workspace</Button>
      </div>
    </>;
    const last = step === "Projects";
    const next = () => {
      setError("");
      if (last) finish();
      else setStep(step === "Connections" && w.owner ? "Members" : "Projects");
    };
    return <div className="mx-auto max-w-xl">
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
      <footer className="mt-6 flex items-center justify-end gap-2">
        {!last && <Button variant="ghost" onClick={finish}>Skip Cloud setup</Button>}
        <Button onClick={next}>{last ? "Set up this computer" : "Continue"}<ArrowRight /></Button>
      </footer>
    </div>;
  }
  return <>
    {(canGoBack || backToTour) &&
      <Button className="fixed top-11 left-5" disabled={busy} variant="ghost" size="sm" onClick={canGoBack ? back : backToTour}><ArrowLeft />Back</Button>}
    {hasSession && <Button className="fixed top-11 right-5" disabled={busy} size="sm" variant="ghost" onClick={() => run(async () => {
      setRoute("home"); setStep("Connections"); await logout();
    })}>Log out</Button>}
    <fieldset disabled={busy} className="onboarding-step min-w-0">{content()}</fieldset>
    {busy && <LoaderCircle aria-label="Working" className="mx-auto my-2 size-4 animate-spin" />}
    {error && <p role="alert" className="mx-auto mt-3 max-w-md text-center text-destructive">{error}</p>}
    {!optional && route === "home" && !pending && <div className="mx-auto mt-4 max-w-xs border-t border-border pt-4 text-center">
      <Button variant="ghost" disabled={!!catalog && busy} onClick={finish}>Continue with Free <ArrowRight /></Button>
      <p className="mt-1 text-xs text-muted-foreground">Work locally with your own subscriptions and keys.</p>
    </div>}
  </>;
}
