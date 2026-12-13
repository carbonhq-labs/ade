import { useEffect, useRef, useState } from "react";
import { invoke, listen, LOCAL, qualify, serverOfPath } from "@/lib/transport";
import type { Project } from "@/types/events";

type Ready = { server: string; path: string; branch: string };
type Setup = { project: string; progress?: string; ready?: Ready; error?: string };
export type CloudPicker = {
  state: Setup | null;
  start: (path: string) => void;
  cancel: () => void;
};

export function discardCloud(server: string) {
  void invoke("discard_cloud", { server }, LOCAL).catch(console.error);
}

export function useCloud(path: string | null, base: string | null, projects: Project[],
  attached: (server: string, list: Project[]) => void) {
  const [state, setState] = useState<Setup | null>(null);
  const active = useRef<string | null>(null);

  function cancel() {
    if (active.current) discardCloud(active.current);
    active.current = null;
    setState(null);
  }

  useEffect(() => {
    if (state && state.project !== path) cancel();
  }, [state, path]);

  useEffect(() => {
    const off = listen<{ server: string; message: string }>("cloud_progress", ({ payload, server }) => {
      if (server !== LOCAL || active.current !== payload.server) return;
      setState((old) => old && !old.ready && !old.error ? { ...old, progress: payload.message } : old);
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
    setState({ project: cwd });
    try {
      const ready = await invoke<Ready>("prepare_cloud", { requestId, cwd, base: path === cwd ? base : null }, LOCAL);
      if (active.current !== id) return discardCloud(ready.server);
      const folder = qualify(ready.path, ready.server);
      let list = await invoke<Project[]>("update_project", {
        path: folder, name: project.name, icon: project.icon, color: project.color, folders: [folder],
      });
      if (project.space) list = await invoke<Project[]>("set_project_space", { path: folder, space: project.space });
      if (active.current !== id) return;
      attached(ready.server, list);
      setState({ project: cwd, ready: { ...ready, path: folder } });
    } catch (e) {
      discardCloud(id);
      if (active.current !== id) return;
      active.current = null;
      setState({ project: cwd, error: String(e) });
    }
  }

  // Sending changes the selection optimistically, before uploads and the first remote call.
  function take() {
    if (!state?.ready || state.project !== path || state.ready.server !== active.current) return null;
    active.current = null;
    setState(null);
    return state.ready;
  }

  return { state, start, cancel, take };
}
