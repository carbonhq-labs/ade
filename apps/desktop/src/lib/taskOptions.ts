import { channel } from "./channel";
import { useEffect } from "react";
import { readLocalStorage, writeLocalStorage } from "@/hooks/useLocalStorage";
import { invoke, listen, LOCAL } from "./transport";
import { hasWorkspace, request, type Overview, type Workspace, type Resource, type TaskLabels } from "./workspaceCloud";
import type { AgentEvent, BranchList, SessionSnapshot } from "@/types/events";

export type TaskOptions = {
  cloud?: boolean;
  workspace?: string;
  user?: string;
  project?: string;
  branch?: string;
  size?: string;
  audience?: Resource["audience"];
  users?: string[];
  pinned?: boolean;
  folders?: string[];
  sharedFolders?: string[];
  tags?: string[];
};

export type Destination = { projectName?: string; repo?: string; pick?: (id: string) => void; active: boolean; select: (active: boolean) => void };

export function sizeAllowed(w: Pick<Workspace, "plan">, size: Overview["sizes"][number]) {
  const ranks = ["plus", "pro", "max"];
  return size.available !== false && ranks.indexOf(w.plan ?? "") >= ranks.indexOf(size.plan ?? "plus");
}

export function cloudBranches(branches: BranchList | null): BranchList | null {
  const pushed = branches?.worktreeBases?.filter(b => b.startsWith("origin/")).map(b => b.slice(7)) ?? [];
  if (!pushed.length) return null;
  const preferred = branches?.defaultBase?.replace(/^origin\//, "");
  return { branches: pushed, worktreeBases: pushed, current: null, dirty: 0,
    defaultBase: preferred && pushed.includes(preferred) ? preferred : pushed[0] };
}

export function sharedLabels(options: TaskOptions): TaskLabels {
  return { folders: options.sharedFolders ?? [], tags: options.tags ?? [] };
}

type RecordInfo = TaskLabels & { pinned?: boolean };
export const organizationChanged = channel<void>();
export const THREAD_FOLDERS_KEY = "carbon.threads.folders";
const orgKey = "carbon.taskOrganization";
export function organization() {
  return readLocalStorage<Record<string, RecordInfo>>(orgKey, {});
}

export function organize(id: string, options: TaskOptions) {
  const folders = [...options.folders ?? [], ...options.sharedFolders ?? []];
  const tags = options.tags ?? [];
  if (!options.folders && !options.sharedFolders && !options.tags && options.pinned === undefined) return;
  writeLocalStorage(orgKey, { ...organization(), [id]: { folders, tags, pinned: options.pinned } });
  organizationChanged.emit();
}

export function transcriptMessages(events: SessionSnapshot["events"]) {
  const messages: { role: string; text: string }[] = [];
  for (const { payload: p } of events) {
    switch (p.type) {
      case "user_message": messages.push({ role: "user", text: p.text }); break;
      case "assistant_text": messages.push({ role: "assistant", text: p.text }); break;
      case "tool_call_started": messages.push({ role: "tool", text: p.name + " " + JSON.stringify(p.input) }); break;
      case "tool_call_updated": messages.push({ role: "tool", text: JSON.stringify(p.input) }); break;
      case "tool_call_completed": messages.push({ role: "output", text: p.result.text }); break;
    }
  }
  return messages;
}

const syncKey = (user: string, workspace: string) => ["carbon.sharedTasks", import.meta.env.VITE_CARBON_CLOUD_URL, user, workspace].join(".");
export async function publishTask(sessionId: string, name: string, options: TaskOptions) {
  if (!options.workspace || !options.user || !options.audience || options.audience === "private") return;
  if (!hasWorkspace(options.user, options.workspace)) throw new Error("Return to the original account to share.");
  const key = syncKey(options.user, options.workspace);
  const { id } = await request<{ id: string }>("transcriptCreate", {
    workspace: options.workspace, name: name.trim().slice(0, 80) || "Local task", audience: options.audience,
    users: options.users ?? [], labels: sharedLabels(options),
  });
  const shares = readLocalStorage<Record<string, string>>(key, {});
  writeLocalStorage(key, { ...shares, [id]: sessionId });
}

export function useTranscriptSync(overview?: Overview) {
  const user = overview?.user.id;
  const shares = JSON.stringify(overview?.workspaces.filter(w => w.plan).flatMap(w =>
    (w.transcripts ?? []).filter(t => t.creator === user).map(t => [w.id, t.id])) ?? []);
  useEffect(() => {
    if (!user || shares === "[]") return;
    const tasks = new Map<string, { workspace: string; id: string }>();
    for (const [workspace, id] of JSON.parse(shares) as [string, string][]) {
      const sessionId = readLocalStorage<Record<string, string>>(syncKey(user, workspace), {})[id];
      if (sessionId) tasks.set(sessionId, { workspace, id });
    }
    if (!tasks.size) return;
    let closed = false;
    const pending = new Set(tasks.keys());
    const unlisten = listen<AgentEvent>("agent_event", ({ server, payload }) => {
      if (server === LOCAL && tasks.has(payload.sessionId) && payload.payload.type !== "delta") pending.add(payload.sessionId);
    });
    let timer: ReturnType<typeof setTimeout>;
    const refresh = () => tasks.forEach((_, sessionId) => pending.add(sessionId));
    async function sync() {
      for (const sessionId of [...pending]) {
        if (closed) return;
        pending.delete(sessionId);
        const { workspace, id } = tasks.get(sessionId)!;
        try {
          const snapshot = await invoke<SessionSnapshot | null>("get_session_by_id", { sessionId }, LOCAL);
          if (!snapshot || closed || !hasWorkspace(user!, workspace)) continue;
          await request("transcriptSync", { workspace, id, messages: transcriptMessages(snapshot.events) });
        } catch { pending.add(sessionId); }
      }
      if (!closed) timer = setTimeout(sync, 2500);
    }
    void sync();
    window.addEventListener("online", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      closed = true;
      clearTimeout(timer);
      window.removeEventListener("online", refresh);
      window.removeEventListener("focus", refresh);
      void unlisten.then(stop => stop());
    };
  }, [shares, user]);
}
