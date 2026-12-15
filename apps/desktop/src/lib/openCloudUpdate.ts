import {
  activeCloudWorkspace, cloudDialog, loadOverview, openCloudTask, request,
  type CloudUpdate, type Overview, type Workspace,
} from "@/lib/workspaceCloud";

export function updateMachine(w: Workspace, item: CloudUpdate) {
  const machine = w.machines.find(m => m.id === item.machine && m.unread !== undefined);
  return machine?.project && !w.projects.some(p => p.id === machine.project) ? undefined : machine;
}

export async function openCloudUpdate(workspace: string, user: string, item: CloudUpdate, current = () => true) {
  const active = () => {
    const w = activeCloudWorkspace(user);
    if (current() && w?.id === workspace && w.plan && w.feed) return w;
  };
  const authorized = (overview: Overview) => {
    const w = active();
    const fresh = overview.workspaces.find(entry => entry.id === workspace);
    if (!w || overview.user.id !== user || !fresh?.plan || !fresh.feed || !updateMachine(fresh, item)) return;
    return updateMachine(w, item);
  };
  if (!active()) return;
  let machine = authorized(await loadOverview());
  if (!machine) return;
  if (item.unread) {
    await request("taskMarkRead", { workspace, ids: [item.id] });
    if (!active()) return;
    machine = authorized(await loadOverview());
  }
  if (machine?.kind === "task") openCloudTask.emit(machine.id);
  if (machine?.kind === "atom") cloudDialog.emit({ machine: machine.id });
}
