import { useEffect, useEffectEvent, useState } from "react";
import { Button } from "@/components/ui/button";
import { readLocalStorage } from "@/hooks/useLocalStorage";
import { hasHostedDelivery, hasPrivateWorkflows, loadOverview, request, type Overview } from "@/lib/workspaceCloud";

type Receipt<T> = {
  state: "queued" | "claimed" | "succeeded" | "failed" | "expired";
  status: number | null; result?: T; message?: string;
};
type Pending<T> = { requestId: string; initial?: Promise<Receipt<T> | undefined> };

function submit<T>(workspace: string, action: string, data: object, requestId = crypto.randomUUID()): Pending<T> {
  const initial = request<Receipt<T>>("workflows/submit", { workspace, requestId, action, data })
    .catch((e): Receipt<T> | undefined => {
      if (e?.status >= 400 && e.status < 500) return { state: "failed", status: e.status, message: e.message };
      return undefined;
    });
  return { requestId, initial };
}

async function receipt<T>(workspace: string, { requestId, initial }: Pending<T>, live: () => boolean) {
  let current = await initial;
  while (live()) {
    if (current) {
      if (current.state === "succeeded" || current.state === "failed" || current.state === "expired") return current;
      if (current.state !== "queued" && current.state !== "claimed") throw new Error("Unknown receipt.");
      await new Promise(resolve => setTimeout(resolve, 1500));
      if (!live()) break;
    }
    current = await request<Receipt<T>>("workflows/receipt", { workspace, requestId }).catch((e): Receipt<T> => {
      if (e?.status === 410) return { state: "expired", status: 410, message: "Receipt expired. Refresh the history before trying again." };
      throw e;
    });
    if (!current) throw new Error("Missing receipt.");
  }
  throw new Error("Closed.");
}

function failure(r: Receipt<unknown>) {
  if (r.message) return r.message;
  if (r.state === "expired") return "Request expired. Check the history before trying again.";
  if (r.status === 402 || r.status === 403) return "Check your plan and access to this private project.";
  if (r.status === 409) return "Check the current project, connections and machine rate before trying again.";
  if (r.status === 429) return "Worker limit reached. Try again later.";
  return "The private worker couldn’t complete this request. Check the history before trying again.";
}

export async function readWorkflow<T>(workspace: string, action: "scheduleList" | "reviewSettings", data: object, live: () => boolean) {
  const r = await receipt(workspace, submit<T>(workspace, action, data), live);
  if (r.state !== "succeeded" || !r.result) throw new Error(failure(r));
  return r.result;
}

export function useTaskWorkflow<T>(overview: Overview | undefined, workspace: string, id: string, scope: string, confirmed: (result: T | undefined) => void) {
  const flow = usePrivateWorkflow<T>(hasHostedDelivery(overview) ? overview : undefined, workspace, `${scope}.${id}`, result => {
    void loadOverview().catch(() => {});
    confirmed(result);
  });
  return { ...flow, send: (action: string, data?: object) => flow.send(action, { id, ...data }) };
}

export function usePrivateWorkflow<T>(overview: Overview | undefined, workspace: string, scope: string, confirmed: (result: T | undefined) => void) {
  const key = `carbon.workflow.${import.meta.env.VITE_CARBON_CLOUD_URL}.${overview?.user.id}.${workspace}.${scope}`;
  const [pending, setPending] = useState<Pending<T> | null>(() => {
    const requestId = hasPrivateWorkflows(overview) && readLocalStorage<string | null>(key, null);
    return requestId ? { requestId } : null;
  });
  const [error, setError] = useState("");
  const complete = useEffectEvent(confirmed);
  function clear(requestId: string) {
    if (readLocalStorage(key, "") === requestId) localStorage.removeItem(key);
    setPending(null);
    setError("");
  }
  useEffect(() => {
    if (!pending) return;
    let live = true;
    receipt(workspace, pending, () => live).then(r => {
      if (!live) return;
      clear(pending.requestId);
      if (r.state === "succeeded") complete(r.result);
      else setError(failure(r));
    }).catch(() => {
      if (live) setError("Couldn’t confirm delivery. Check the receipt before trying again.");
    });
    return () => { live = false; };
  }, [pending, workspace, key]);

  function send(action: string, data: object) {
    if (pending || !hasPrivateWorkflows(overview)) return;
    setError("");
    const saved = readLocalStorage<string | null>(key, null);
    if (saved) return setPending(current => current ?? { requestId: saved });
    const requestId = crypto.randomUUID();
    try {
      localStorage.setItem(key, JSON.stringify(requestId));
    } catch {
      return setError("Allow local storage to save a delivery receipt before sending.");
    }
    setPending(submit<T>(workspace, action, data, requestId));
  }
  const notice = error ? <div className="sticky bottom-0 grid gap-2 rounded-lg bg-background p-2">
    <p role="alert" className="text-destructive">{error}</p>
    {pending && <div className="flex gap-2">
      <Button size="sm" onClick={() => { setError(""); setPending({ requestId: pending.requestId }); }}>Check receipt</Button>
      <Button size="sm" variant="ghost" onClick={() => clear(pending.requestId)}>Dismiss receipt</Button>
    </div>}
  </div> : pending && <p role="status" className="text-muted-foreground">Waiting for the private worker… You can close this view and check back later.</p>;
  return { send, notice, pending: !!pending };
}
