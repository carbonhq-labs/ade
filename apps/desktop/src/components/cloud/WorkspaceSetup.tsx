import { useState } from "react";
import { ArrowLeft, ArrowRight, CircleCheck, LoaderCircle, RefreshCw, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { request } from "@/lib/workspaceCloud";
import Plans from "./Plans";
import { useCloud } from "./useCloud";

export default function WorkspaceSetup({ onFree }: { onFree?: () => void }) {
  const { overview, w, plan, pending, busy, error, setError, setPending, run, refresh, checkout, portal, enterWorkspace } = useCloud(true);
  const [route, setRoute] = useState<"home" | "join" | "create">("home");
  const [choice, setChoice] = useState("");
  const joining = route === "join";
  const sandbox = overview?.sandbox;
  const again = () => run(async () => {
    if (!sandbox && w?.owner && (pending || w.billing)) await request("sync", { workspace: w.id });
    await refresh();
  });
  const choose = (id: string) => {
    setChoice(id);
    if (w?.owner && !w.billing) run(() => checkout(w.id, id));
    else setRoute("create");
  };
  function content() {
    if (!overview) return null;
    if (sandbox && !w && !sandbox.enrollment) return <div className="grid justify-items-center gap-3">
      <p>Workspace creation is unavailable on this server.</p>
      {onFree && <Button onClick={onFree}>Continue with Free<ArrowRight /></Button>}
    </div>;
    if (route !== "home" || (sandbox && !w)) return <form className="mx-auto grid max-w-sm gap-4 text-center" onSubmit={e => {
      e.preventDefault();
      const value = String(new FormData(e.currentTarget).get("value"));
      run(async () => {
        const id = await enterWorkspace(joining, value);
        setRoute("home");
        if (!joining && choice) await checkout(id, choice);
      });
    }}>
      <h1 className="text-center text-2xl font-medium tracking-tight">{joining ? "Join a workspace" : "Name your workspace"}</h1>
      {sandbox && <p className="text-sm text-pretty text-muted-foreground">Your workspace starts without a subscription. You can try a plan in the Polar sandbox next.</p>}
      <Input required autoFocus name="value" className="h-10" aria-label={joining ? "Invite code" : "Workspace name"}
        placeholder={joining ? "Paste your invite code" : "Workspace name"} />
      <Button>{sandbox ? "Create workspace" : joining ? "Join workspace" : choice ? "Continue to checkout" : "Choose plan"}</Button>
      {sandbox && onFree && <Button type="button" variant="ghost" onClick={onFree}>Continue with Free<ArrowRight /></Button>}
    </form>;
    if (sandbox && w && plan) {
      const available = Math.max(0, plan.minutes - Math.ceil(w.reserved / 60));
      return <section className="mx-auto grid max-w-md justify-items-center gap-4 text-center">
        <CircleCheck aria-hidden className="size-8 stroke-[1.5] text-emerald-600 dark:text-emerald-400" />
        <div className="grid gap-1">
          <h2 className="text-xl font-medium tracking-tight" role="status">{plan.name} verified</h2>
          <p className="break-words text-sm text-muted-foreground">{w.name} · Polar sandbox</p>
        </div>
        <div className="grid w-full gap-1 rounded-xl bg-card px-5 py-4 shadow-(--shadow-surface) ring-1 ring-foreground/10">
          <strong className="text-2xl font-medium tracking-tight tabular-nums">{available.toLocaleString("en-US")}</strong>
          <p>of {plan.minutes.toLocaleString("en-US")} weighted machine minutes available</p>
          <p className="mt-1 text-xs text-muted-foreground">Test allowance only. No real charges or paid machines.</p>
        </div>
        <div className="flex flex-wrap justify-center gap-2">
          {w.owner && sandbox.checkout && <Button variant="outline" onClick={() => run(() => portal(w.id))}>Manage subscription</Button>}
          {onFree ? <Button onClick={onFree}>Continue<ArrowRight /></Button> : <Button onClick={again}><RefreshCw />Refresh</Button>}
        </div>
      </section>;
    }
    if (sandbox && (!sandbox.checkout || !w?.owner)) return <div className="grid justify-items-center gap-3">
      <p>Sandbox checkout is unavailable for this workspace.</p>
      {onFree && <Button onClick={onFree}>Continue with Free<ArrowRight /></Button>}
    </div>;
    if (pending && !plan) return <section className="mx-auto grid max-w-md justify-items-center gap-4 text-center">
      <h1 className="text-2xl font-medium tracking-tight">Finish checkout in your browser</h1>
      <p className="text-muted-foreground" role="status">{sandbox
        ? "Waiting for Polar to verify your sandbox subscription. Returning to Carbon won’t activate a plan on its own."
        : "We’ll continue once your subscription is active."}</p>
      <div className="flex gap-2">
        <Button variant="outline" onClick={() => run(() => checkout(pending, choice))}>Reopen checkout</Button>
        <Button onClick={again}><RefreshCw />Check payment</Button>
      </div>
    </section>;
    if (!w || !plan) return <>
      {w?.billing ? <section className="grid justify-items-center gap-4">
        <h1 className="text-2xl font-medium">Renew {w.name}</h1>
        <Button onClick={() => run(() => portal(w.id))}>Manage subscription</Button>
        <Button variant="outline" onClick={again}>Check subscription</Button>
      </section> : <Plans catalog={overview} choose={choose} />}
      <div className="mt-6 text-center">
        {onFree ? <Button type="button" variant="outline" onClick={onFree}>Continue with Free<ArrowRight /></Button> : sandbox ? null
          : <Button variant="outline" onClick={() => { setError(""); setRoute("join"); }}><Users />Join a workspace</Button>}
      </div>
    </>;
    return <div className="flex flex-wrap gap-2">
      <Button variant="outline" size="sm" onClick={() => setRoute("join")}>Join a workspace</Button>
      <Button variant="outline" size="sm" onClick={() => { setChoice(""); setRoute("create"); }}>New workspace</Button>
    </div>;
  }
  return <>
    {(pending || route !== "home") && <Button className="mb-3" disabled={busy} variant="ghost" size="sm" onClick={() => {
      setError("");
      setPending("");
      setRoute("home");
    }}><ArrowLeft />Back</Button>}
    <fieldset disabled={busy} className="min-w-0">{content()}</fieldset>
    {busy && <LoaderCircle aria-label="Working" className="mx-auto my-2 size-4 animate-spin" />}
    {error && <p role="alert" className="mt-3 text-destructive">{error}</p>}
  </>;
}
