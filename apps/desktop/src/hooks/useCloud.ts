import { useEffect, useRef, useState } from "react";
import { AGENT_NAMES, HARNESS_ORDER } from "@/lib/model";
import { cloudAccountState } from "@/lib/cloudAccounts";
import { invoke, listen, LOCAL, qualify, serverOfPath } from "@/lib/transport";
import type { AgentAccounts, BranchList, Harness, Project } from "@/types/events";

type Ready = { server: string; path: string; branch: string };
type Setup = {
  source?: string;
  project: string;
  progress?: string;
  ready?: Ready;
  error?: string;
  login?: { server: string; harness: Harness; canLogin: boolean; recheck: () => void };
};
export type CloudPicker = {
  state: Setup | null;
  start: (path: string) => void;
  cancel: () => void;
};

export function discardCloud(server: string) {
  void invoke("discard_cloud", { server }, LOCAL).catch(console.error);
}

export function useCloud(path: string | null, base: string | null, projects: Project[], harness: Harness,
  attached: (server: string, list: Project[]) => void, source?: string) {
  const [setup, setSetup] = useState<Setup | null>(null);
  const active = useRef<string | null>(null);

  const ready = setup?.ready;
  const [check, setCheck] = useState<{ machine: Ready; accounts: AgentAccounts[] } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const needsAccount = HARNESS_ORDER.includes(harness);

  useEffect(() => {
    if (!ready) return;
    let live = true;
    invoke<AgentAccounts[]>("agent_accounts", { cwd: ready.path }, ready.server)
      .then((accounts) => { if (live) setCheck({ machine: ready, accounts }); })
      .catch(() => { if (live) setCheck({ machine: ready, accounts: [] }); });
    return () => { live = false; };
  }, [ready, attempt]);

  function recheck() {
    setCheck(null);
    setAttempt((n) => n + 1);
  }

  // A different agent can be picked while setup is running or after it finishes.
  let state = setup;
  if (setup && ready && needsAccount) {
    const agent = check?.machine === ready ? check.accounts.find((a) => a.harness === harness) : null;
    const status = cloudAccountState(agent);
    if (check?.machine !== ready) {
      state = { project: setup.project, progress: "Checking Cloud sign-in…" };
    } else if (status !== "connected") {
      const label = agent?.label ?? AGENT_NAMES[harness];
      state = {
        project: setup.project,
        progress: status === "missing" ? `${label} isn’t installed on Cloud`
          : status === "signed_out" ? `Sign in to ${label} on Cloud` : `Couldn’t verify ${label} sign-in on Cloud`,
        login: { server: ready.server, harness, canLogin: status === "signed_out", recheck },
      };
    }
  }

  function cancel() {
    if (active.current) discardCloud(active.current);
    active.current = null;
    setSetup(null);
  }

  useEffect(() => {
    if (setup && (setup.project !== path || setup.source !== source)) cancel();
  }, [setup, path, source]);

  useEffect(() => {
    const off = listen<{ server: string; message: string }>("cloud_progress", ({ payload, server }) => {
      if (server !== LOCAL || active.current !== payload.server) return;
      setSetup((old) => old && !old.ready && !old.error ? { ...old, progress: payload.message } : old);
    });
    return () => {
      void off.then((remove) => remove());
      if (active.current) discardCloud(active.current);
    };
  }, []);

  async function start(cwd: string) {
    const project = projects.find((p) => p.path === cwd);
    if (!project || serverOfPath(cwd) !== LOCAL) return;
    cancel();
    const requestId = crypto.randomUUID();
    const id = `cloud-${requestId}`;
    active.current = id;
    setSetup({ source, project: cwd });
    try {
      const startRef = source ? (await invoke<BranchList>("list_branches", { cwd }, LOCAL)).defaultBase : base;
      if (active.current !== id) return;
      const ready = await invoke<Ready>("prepare_cloud", { requestId, cwd, base: path === cwd ? startRef : null }, LOCAL);
      if (active.current !== id) return discardCloud(ready.server);
      const folder = qualify(ready.path, ready.server);
      let list = await invoke<Project[]>("update_project", {
        path: folder, name: project.name, icon: project.icon, color: project.color, folders: [folder],
      });
      if (project.space) list = await invoke<Project[]>("set_project_space", { path: folder, space: project.space });
      if (active.current !== id) return;
      attached(ready.server, list);
      setSetup({ source, project: cwd, ready: { ...ready, path: folder } });
    } catch (e) {
      discardCloud(id);
      if (active.current !== id) return;
      active.current = null;
      setSetup({ source, project: cwd, error: String(e) });
    }
  }

  // Sending changes the selection optimistically, before uploads and the first remote call.
  function take() {
    if (!state?.ready || setup?.source !== source || state.project !== path || state.ready.server !== active.current) return null;
    active.current = null;
    setSetup(null);
    return state.ready;
  }

  return { state: setup?.source === source ? state : null, start, cancel, take };
}
