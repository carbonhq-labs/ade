import { useCallback, useEffect, useState, type ReactNode } from "react";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { TooltipProvider } from "@/components/ui/tooltip";
import { readUserProfile, saveUserProfile, setOwnerProfile, syncOwnerProfile, type UserProfile } from "@/lib/userProfile";
import { readLocalStorage, writeLocalStorage } from "@/hooks/useLocalStorage";
import { invoke, LOCAL } from "@/lib/transport";
import LandingMorph from "./LandingMorph";
import LocalSetup from "./LocalSetup";
import { Profile } from "./SetupFields";
import Tour, { tour, type Stop } from "./Tour";
import Welcome from "./Welcome";

const completionKey = "carbon.onboarding.complete";
const currentVersion = 2;

export default function FirstLaunch({ children }: { children: ReactNode }) {
  const [started, setStarted] = useState(false);
  const [version, setVersion] = useState<number>();
  const [landing, setLanding] = useState(false);
  useEffect(() => {
    let live = true;
    const cached = readLocalStorage<boolean | number>(completionKey, readLocalStorage("carbon.cloud-onboarding.complete", false));
    const check = "__TAURI_INTERNALS__" in window
      ? invoke<number>("onboarding_complete", { finish: false }, LOCAL).catch(() => cached)
      : Promise.resolve(cached);
    void check.then(value => { if (live) setVersion(Number(value)); });
    return () => { live = false; };
  }, []);
  const finish = useCallback(() => {
    writeLocalStorage(completionKey, currentVersion);
    if ("__TAURI_INTERNALS__" in window) void invoke("onboarding_complete", { finish: true }, LOCAL).catch(() => {});
    setLanding(false);
    setVersion(currentVersion);
  }, []);
  if (version === undefined) return null;
  if (!version && !started) return <Screen><Intro start={() => setStarted(true)} /></Screen>;
  const complete = version >= currentVersion;
  return <>
    {(complete || landing) && <div className={landing ? "task-landing fixed inset-0 opacity-0" : "contents"} inert={landing}>{children}</div>}
    {!complete && <Onboarding catchUp={version === 1} finish={finish} landing={landing}
      back={() => setStarted(false)}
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

type Stage = "profile" | "tour" | "local";

function Onboarding({ finish, catchUp, landing, land, back }: {
  finish: () => void; catchUp: boolean; landing: boolean; land: () => void; back: () => void;
}) {
  const [stage, setStage] = useState<Stage>("profile");
  const [stop, setStop] = useState<Stop>(tour[0].name);
  const index = tour.findIndex(item => item.name === stop);
  const afterTour = () => setStage("local");
  const next = tour[index + 1];
  return <Screen landing={landing}>
    {catchUp && <Button className="fixed top-11 right-5 z-10" size="sm" variant="ghost" onClick={finish}>Skip onboarding</Button>}
    {stage === "profile" && <ProfileStep next={() => { setStop(tour[0].name); setStage("tour"); }}
      back={catchUp ? undefined : back} />}
    {stage === "tour" && <div className="text-center">
      <Button className="fixed top-11 left-5" variant="ghost" size="sm"
        onClick={() => index ? setStop(tour[index - 1].name) : setStage("profile")}><ArrowLeft />Back</Button>
      <Tour name={stop} jump={setStop} />
      <div className="mt-7 flex justify-center gap-2">
        {next && <Button variant="ghost" onClick={afterTour}>Skip tour</Button>}
        <Button onClick={() => next ? setStop(next.name) : afterTour()}>
          {next ? "Next" : "Set up agents"}<ArrowRight />
        </Button>
      </div>
    </div>}
    {stage === "local" && <LocalSetup back={() => setStage("tour")} finish={land} skip={catchUp ? undefined : finish} />}
  </Screen>;
}

function ProfileStep({ next, back }: { next: () => void; back?: () => void }) {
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
  const value = draft ?? profile;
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
