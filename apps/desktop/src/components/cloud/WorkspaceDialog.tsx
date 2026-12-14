import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, Atom, Clock, Cloud, LoaderCircle, RefreshCw, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select-field";
import {
  openCloudTask, cloudDialog, external, managedCloud, useCloudSync, useCloudAccount, selectWorkspace, loadOverview, request, signedIn, signOut, socialLogin,
  type Catalog, type Launch, type Provider,
} from "@/lib/workspaceCloud";

import { CopyDialog } from "./SharedItems";
import Workspace from "./Workspace";
import Connections from "./Connections";

export type Run = (action: () => Promise<void>) => void;

export default function WorkspaceDialog() {
  useCloudSync();
  const [launch, setLaunch] = useState<Launch>();
  useEffect(() => cloudDialog.subscribe(setLaunch), []);
  useEffect(() => openCloudTask.subscribe(() => setLaunch(undefined)), []);
  if (!managedCloud) return null;
  return <><CopyDialog />{launch && <Dialog open onOpenChange={open => { if (!open) setLaunch(undefined); }}>
    <DialogContent aria-describedby={undefined} className="flex max-h-[92dvh] w-[94vw] max-w-[835px] motion-reduce:animate-none [&_button]:rounded-full [&_button]:transition-colors [&_button:active]:scale-none! [&_button:active]:translate-none! flex-col gap-0 overflow-y-auto p-0 text-ui">
      <Content launch={launch} />
    </DialogContent>
  </Dialog>}</>;
}

export function useCloud() {
  const [catalog, setCatalog] = useState<Catalog>();
  const { overview, hasSession, w, plan } = useCloudAccount();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [pending, setPending] = useState("");
  const generation = useRef(0);
  const refresh = useCallback(async () => {
    const n = ++generation.current;
    if (signedIn()) {
      const current = await loadOverview().catch(async error => {
        if (signedIn()) throw error;
        const plans = await request<Catalog>("plans");
        if (n === generation.current) { setCatalog(plans); setPending(""); }
      });
      if (!current) return;
      if (n !== generation.current) return;
      setCatalog(current);
      if (current.workspaces.some(w => w.id === pending && w.plan)) setPending("");
    } else {
      const plans = await request<Catalog>("plans");
      if (n === generation.current) setCatalog(plans);
    }
  }, [pending]);
  const run: Run = useCallback(async action => {
    setBusy(true);
    setError("");
    try { await action(); }
    catch (e) {
      if (!signedIn()) setPending("");
      setError(e instanceof Error ? e.message : "Something went wrong.");
    } finally { setBusy(false); }
  }, []);
  useEffect(() => { run(refresh); }, [refresh, run]);
  useEffect(() => {
    if (!overview) return;
    const sync = () => {
      if (busy) return;
      const update = async () => {
        if (pending) await request("sync", { workspace: pending });
        await refresh();
      };
      void update().catch(e => {
        if (!signedIn()) setPending("");
        setError(String(e.message));
      });
    };
    const timer = setInterval(sync, pending ? 5000 : 10000);
    window.addEventListener("focus", sync);
    return () => { clearInterval(timer); window.removeEventListener("focus", sync); };
  }, [busy, overview, refresh, pending]);
  async function checkout(workspace: string, plan: string) {
    const { url } = await request<{ url: string }>("checkout", { workspace, plan });
    await external(url);
    setPending(workspace);
  }
  async function logout() {
    ++generation.current;
    await signOut();
    setPending("");
  }
  async function enterWorkspace(join: boolean, value: string) {
    const { id } = await request<{ id: string }>(join ? "join" : "workspace", join ? { code: value } : { name: value });
    selectWorkspace(id);
    setPending("");
    await refresh();
    return id;
  }
  return { catalog: overview ?? catalog, overview, hasSession, w, plan, pending, busy, error, setError, setSelected: selectWorkspace, setPending,
    run, refresh, checkout, enterWorkspace, logout };
}

function Content({ launch }: { launch: Launch }) {
  const { catalog, overview, hasSession, w, plan, pending, busy, error, setError, setSelected, setPending,
    run, refresh, checkout, enterWorkspace, logout } = useCloud();
  const [requested, setRequested] = useState<Provider>();
  const [page, setPage] = useState<"home" | "signin" | "create" | "join" | "connections">(launch.connections ? "connections" : launch.page ?? "home");
  const [choice, setChoice] = useState("");
  const join = page === "join";
  const authenticated = !!overview;
  const paid = overview?.workspaces.some(item => item.plan);
  const showingConnections = page === "connections" && paid;
  function connect(provider?: Provider) {
    setRequested(provider);
    setPage("connections");
  }
  function choose(plan: string) {
    setChoice(plan);
    if (w?.owner) run(() => checkout(w.id, plan));
    else setPage("create");
  }
  function submit(value: string) {
    run(async () => {
      const id = await enterWorkspace(join, value);
      setPage("home");
      if (!join && choice) await checkout(id, choice);
    });
  }
  return <>
    <header className="flex items-center gap-2 border-b border-border px-5 py-4 pr-12">
      {page !== "home" ? <Button aria-label="Back" size="icon-xs" variant="ghost" onClick={() => { setPage("home"); setError(""); }}>
        <ArrowLeft /></Button> : <Cloud className="size-4" />}
      <DialogTitle>Carbon Cloud</DialogTitle>
      <span className="text-xs text-muted-foreground">{catalog?.demo ? "Local test" : "Polar sandbox"}</span>
      <span className="ml-auto" />
      {busy ? <LoaderCircle aria-label="Working" className="size-4 animate-spin" /> :
        <Button size="icon-xs" variant="ghost" aria-label="Refresh workspace" onClick={() => run(async () => {
          if (w?.owner) await request("sync", { workspace: w.id });
          await refresh();
        })}><RefreshCw /></Button>}
      {hasSession && <Button size="xs" variant="ghost" disabled={busy} onClick={() => run(async () => {
        await logout();
        setPage("home");
      })}>Log out</Button>}
    </header>
    {error && <p role="alert" className="mx-5 mt-3 text-destructive">{error}</p>}
    <fieldset disabled={busy} className="min-w-0 p-5">
      {!catalog ? <p className="text-muted-foreground">{error ? "Check your Cloud connection and refresh." : "Loading plans…"}</p> :
        !authenticated && page !== "home" ? <Auth catalog={catalog} run={run} done={async () => {
          await refresh();
          if (page === "signin") setPage("home");
        }} /> :
        page === "create" || join ? (
          <form className="mx-auto grid max-w-sm gap-4 py-6" onSubmit={e => {
            e.preventDefault(); submit(String(new FormData(e.currentTarget).get("value")));
          }}>
            <h2 className="text-lg font-medium">{join ? "Join a workspace" : "Name your workspace"}</h2>
            <Input required autoFocus name="value" aria-label={join ? "Invite code" : "Workspace name"} placeholder={join ? "Paste your invite code" : "Workspace name"} />
            <Button>{join ? "Join workspace" : choice ? "Continue to checkout" : "Choose plan"}</Button>
          </form>
        ) : <>
          {showingConnections && overview && <Connections overview={overview} run={run} refresh={refresh}
            initial={requested} done={() => setPage("home")} />}
          <div hidden={showingConnections}>
            {overview && <div className="mb-4 flex flex-wrap items-center gap-2">
              {w ? <SelectField size="sm" label="Workspace" value={w.id} options={overview.workspaces.map(x => ({ value: x.id, label: x.name }))}
                onChange={id => { setSelected(id); setPending(""); }} className="max-w-56" /> : <span>{overview.user.name}</span>}
              <span className="ml-auto" />
              {paid && <Button variant="ghost" size="sm" onClick={() => connect()}>Connections</Button>}
              <Button variant="ghost" size="sm" onClick={() => setPage("join")}>Join</Button>
              <Button variant="outline" size="sm" onClick={() => { setChoice(""); setPage("create"); }}>New workspace</Button>
            </div>}
            {w && plan && overview ? <Workspace key={w.id} w={w} overview={overview} launch={launch} plan={plan}
              refresh={refresh} run={run} connect={connect} /> : w && !w.owner ? <p>Ask the workspace owner to renew Cloud access.</p> :
              w?.billing ? <div className="grid justify-items-center gap-3 py-6">
                <p>Refresh your subscription or manage billing in Polar.</p>
                <Button onClick={() => run(async () => {
                  await external((await request<{ url: string }>("portal", { workspace: w.id })).url);
                })}>Manage subscription</Button>
              </div> : <Plans catalog={catalog} choose={choose} />}
            {pending && !plan && <p role="status" className="mt-4 text-center text-muted-foreground">Complete checkout in your browser. This window updates automatically.</p>}
            {!overview && <div className="mt-5 flex items-center justify-center gap-2">
              <Button size="sm" variant="ghost" onClick={() => setPage("signin")}>Sign in</Button>
              <Button size="sm" variant="outline" onClick={() => setPage("join")}><Users />Join a workspace</Button>
            </div>}
          </div>
        </>}
    </fieldset>
  </>;
}

export function Plans({ catalog, choose }: { catalog: Catalog; choose: (plan: string) => void }) {
  const colors = ["#397dc7", "#12917c", "#9351ba"];
  return <section className="pt-4 text-center">
    <h2 className="text-[22px] font-medium tracking-tight">Choose a plan</h2>
    <p className="mt-2 text-muted-foreground">One monthly subscription for your workspace. Unlimited members.</p>
    <p className="mt-1 text-muted-foreground">Free runs locally with your subscriptions and keys. No cloud or shared workspace.</p>
    {catalog.preview && <p className="mt-2">Test checkout only. Machines and Cloud Atoms are disabled in this preview.</p>}
    <div className="mt-7 grid gap-3 text-left sm:grid-cols-3">
      {catalog.plans.map((plan, index) => <div key={plan.id} className="rounded-xl bg-card p-1.5 shadow-(--shadow-surface) ring-1 ring-foreground/10">
        <div className="relative isolate flex h-28 flex-col justify-between overflow-hidden rounded-md p-4 text-white"
          style={{ background: `radial-gradient(ellipse at top left, ${colors[index]}, transparent 96%), #101221` }}>
          <div className="absolute inset-0 -z-10 opacity-60" style={{
            backgroundImage: "radial-gradient(#0b1021 1px, transparent 1.25px),radial-gradient(#0b1021 1px, transparent 1.25px)",
            backgroundSize: "8px 8px", backgroundPosition: "0 0,4px 4px", maskImage: "linear-gradient(160deg, black, transparent)",
          }} />
          <h3 className="font-medium">{plan.name}</h3>
          <p><strong className="text-3xl font-medium tracking-tight">${plan.dollars}</strong> <span className="text-white/75">/mo</span></p>
        </div>
        <div className="grid gap-3 px-3 py-4 [&_p]:flex [&_p]:items-center [&_p]:gap-2 [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground">
          <p><Clock strokeWidth={1.5} />{plan.minutes.toLocaleString("en-US")} machine minutes</p>
          <p><Users strokeWidth={1.5} />Shared workspace</p>
          <p><Cloud strokeWidth={1.5} />Cloud machines</p>
          <p><Atom strokeWidth={1.5} />Cloud Atoms</p>
        </div>
        <div className="p-2"><Button className="w-full" onClick={() => choose(plan.id)}>Get {plan.name}</Button></div>
      </div>)}
    </div>
    <p className="mt-4 text-xs text-muted-foreground">Each 4 GB of RAM uses one machine minute per minute awake. Model usage stays on your account.</p>
  </section>;
}

export function Auth({ catalog, run, done }: { catalog: Catalog; run: Run; done: () => Promise<void> }) {
  const [signup, setSignup] = useState(false);
  const [exchange, setExchange] = useState<(code: string) => Promise<void>>();
  return <form className="mx-auto grid max-w-xs gap-3 py-5" onSubmit={event => {
    event.preventDefault();
    const { previewCode, ...values } = Object.fromEntries(new FormData(event.currentTarget));
    run(async () => {
      if (exchange) await exchange(String(values.code));
      else await request(signup ? "api/auth/sign-up/email" : "api/auth/sign-in/email", values, undefined, previewCode ? String(previewCode) : undefined);
      await done();
    });
  }}>
    <h2 className="mb-1 text-center text-lg font-medium">{signup ? "Create your Carbon account" : "Sign in to Carbon"}</h2>
    {exchange ? <>
      <Input name="code" required placeholder="Code from your browser" aria-label="Sign-in code" />
      <Button>Finish sign-in</Button>
      <Button type="button" variant="ghost" onClick={() => setExchange(undefined)}>Use another method</Button>
    </> : <>
      {catalog.providers.map(id => <Button key={id} type="button" variant="outline"
        onClick={() => run(async () => { const finish = await socialLogin(id); setExchange(() => finish); })}>
        Continue with {id === "github" ? "GitHub" : "Google"}</Button>)}
      {signup && catalog.preview && <Input required name="previewCode" type="password" autoComplete="off" aria-label="Preview code" placeholder="Preview code" />}
      {signup && <Input required name="name" aria-label="Name" placeholder="Name" autoComplete="name" />}
      <Input required name="email" type="email" aria-label="Email" placeholder="Email" autoComplete="email" />
      <Input required minLength={8} name="password" type="password" aria-label="Password" placeholder="Password" autoComplete={signup ? "new-password" : "current-password"} />
      <Button>{signup ? "Create account" : "Sign in"}</Button>
      <Button type="button" variant="ghost" onClick={() => setSignup(!signup)}>{signup ? "Use an existing account" : "Create an account"}</Button>
    </>}
  </form>;
}
