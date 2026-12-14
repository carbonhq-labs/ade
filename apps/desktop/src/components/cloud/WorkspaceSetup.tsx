import { useState } from "react";
import { ArrowLeft, ArrowRight, LoaderCircle, RefreshCw, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { external, request } from "@/lib/workspaceCloud";
import Plans from "./Plans";
import { useCloud } from "./useCloud";

export default function WorkspaceSetup({ onFree }: { onFree?: () => void }) {
  const { overview, w, plan, pending, busy, error, setError, setPending, run, refresh, checkout, enterWorkspace } = useCloud();
  const [route, setRoute] = useState<"home" | "join" | "create">("home");
  const [choice, setChoice] = useState("");
  const joining = route === "join";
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
    if (!overview) return null;
    if (route !== "home") return <form className="mx-auto grid max-w-sm gap-4" onSubmit={e => {
      e.preventDefault();
      const value = String(new FormData(e.currentTarget).get("value"));
      run(async () => {
        const id = await enterWorkspace(joining, value);
        setRoute("home");
        if (!joining && choice) await checkout(id, choice);
      });
    }}>
      <h1 className="text-center text-2xl font-medium tracking-tight">{joining ? "Join a workspace" : "Name your workspace"}</h1>
      <Input required autoFocus name="value" className="h-10" aria-label={joining ? "Invite code" : "Workspace name"}
        placeholder={joining ? "Paste your invite code" : "Workspace name"} />
      <Button>{joining ? "Join workspace" : choice ? "Continue to checkout" : "Choose plan"}</Button>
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
      </section> : <Plans catalog={overview} choose={choose} />}
      <div className="mt-6 text-center">
        {onFree ? <Button type="button" variant="outline" onClick={onFree}>Continue with Free<ArrowRight /></Button>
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
