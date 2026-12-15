import { groupFor, machinesOf, type MachineProject } from "./projectMachines";
import { invoke, LOCAL, serverOfPath } from "./transport";
import type { AgentAvailability, Harness, SessionSnapshot } from "@/types/events";

export function continuationProject(projects: MachineProject[], path: string) {
  const project = groupFor(projects, path);
  if (project || !serverOfPath(path).startsWith("cloud-")) return project;
  // A disposable Cloud checkout contributes history but cannot host a second session.
  return projects.find(p => p.lookupFolders?.includes(path));
}

export function otherCheckouts(project: MachineProject, server: string) {
  return machinesOf(project).filter(p => {
    const id = serverOfPath(p.path);
    return id !== server && !id.startsWith("cloud-");
  });
}

export async function moveConversation(
  sessionId: string, harness: Harness, path: string, wake: boolean,
  stage: (stage: string) => void, current: () => boolean,
) {
  const server = serverOfPath(path);
  if (wake) {
    stage("Waking");
    await invoke("wake_server", { server }, LOCAL);
  }
  if (!current()) return;
  stage(server === LOCAL ? "Preparing device" : "Setting up");
  const [target, agents] = await Promise.all([
    invoke<string>("continuation_target", { cwd: path }, server),
    invoke<AgentAvailability[]>("agent_availability", {}, server),
  ]);
  if (!current()) return;
  const agent = agents.find(a => a.harness === harness);
  if (!agent?.available) throw Error(agent?.reason || "The agent is unavailable on this machine.");
  stage("Capturing");
  const transfer = await invoke("capture_continuation", { sessionId, target });
  if (!current()) return;
  stage("Restoring");
  return invoke<SessionSnapshot>("restore_continuation", { cwd: path, transfer }, server);
}
