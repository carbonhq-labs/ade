import { useCallback, useEffect, useRef, useState } from "react";
import { external, hostedHandoff, loadOverview, request, selectWorkspace, signedIn, signOut, useCloudAccount, type Catalog } from "@/lib/workspaceCloud";

export type Run = (action: () => Promise<void>) => void;

export function useCloud(billing = false) {
  const [catalog, setCatalog] = useState<Catalog>();
  const { overview, hasSession, w, plan } = useCloudAccount(billing);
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
        if (pending && !overview.sandbox && !overview.hosted) await request("sync", { workspace: pending });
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
  async function openBilling(action: "checkout" | "portal", workspace: string, plan?: string) {
    const { url } = await request<{ url: string }>(action, { workspace, plan });
    if (overview?.hosted && !hostedHandoff(url)) throw new Error("Couldn’t verify the hosted billing link.");
    if (overview?.sandbox && !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/handoff\/[\w-]{43}$/.test(url)) {
      throw new Error("Couldn’t verify the sandbox billing link.");
    }
    await external(url);
  }
  async function checkout(workspace: string, plan: string) {
    await openBilling("checkout", workspace, plan);
    setPending(workspace);
  }
  async function logout() {
    ++generation.current;
    await signOut();
    setPending("");
  }
  async function enterWorkspace(join: boolean, value: string) {
    const path = join ? "join" : overview?.sandbox || overview?.hosted ? "onboarding/workspace" : "workspace";
    const { id } = await request<{ id: string }>(path, join ? { code: value } : { name: value });
    selectWorkspace(id);
    setPending("");
    await refresh();
    return id;
  }
  return { catalog: overview ?? catalog, overview, hasSession, w, plan, pending, busy, error, setError, setSelected: selectWorkspace, setPending,
    run, refresh, checkout, portal: (workspace: string) => openBilling("portal", workspace), enterWorkspace, logout };
}
