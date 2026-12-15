import { readLocalStorage } from "./useLocalStorage";
import { useRef, useState } from "react";
import { groupFor, remoteOf, type MachineProject } from "@/lib/projectMachines";
import { canPublish, cloudDialog, openCloudSettings, loadOverview, request, useCloudAccount } from "@/lib/workspaceCloud";
import { cloudBranches, organize, publishTask, sharedLabels, sizeAllowed, useTranscriptSync, type TaskOptions } from "@/lib/taskOptions";
import type { BranchList } from "@/types/events";
import type { Draft } from "./useDrafts";
import type { LaunchSetup } from "@/components/cloud/MachineSetupLaunch";
import { uniqueProject, useSetupReview } from "@/components/cloud/SetupReview";

export function useComposerTask({ projects, path, branches, draft, update, local, error, onStarted, harness }: {
  harness?: string; onStarted?: (id: string) => void; projects: MachineProject[]; path: string | null; branches: BranchList | null; draft?: Draft;
  update: (id: string, value: Partial<Draft>) => void; local: boolean; error: (message: string) => void;
}) {
  const { w, overview, plan, ready } = useCloudAccount();
  useTranscriptSync(overview);
  const [fresh, setFresh] = useState<TaskOptions>({});
  const options = draft ? draft.taskOptions ?? {} : fresh;
  const sending = useRef(false);
  const setup = useRef<LaunchSetup>(null);
  const [pending, setPending] = useState(false);
  const team = plan && (options.cloud || local) ? w : undefined;
  const group = groupFor(projects, path);
  const remote = group && remoteOf(group);
  const repo = remote?.startsWith("github.com/") ? remote.slice(11) : undefined;
  const linked = local && path && w && overview ? readLocalStorage("cloud.project." + overview.user.id + "." + w.id + "." + path, "") : "";
  const chosen = options.project || linked;
  const project = chosen ? w?.projects.find(p => !p.archived && p.id === chosen) : uniqueProject(w?.projects ?? [], repo);
  const pushed = path && project?.repo ? cloudBranches(branches) : null;
  const mismatch = !!options.workspace && (options.workspace !== team?.id || options.user !== overview?.user.id);
  const available = options.cloud && team && overview ? overview.sizes.filter(s => sizeAllowed(team, s)) : [];
  const size = options.size ?? project?.size ?? available.find(s => s.id === "large")?.id ?? available[0]?.id;
  const review = useSetupReview(team, !mismatch && options.cloud && team && overview?.projectSetup ? project : undefined, overview?.user.id, draft?.id);
  const launch = !mismatch && options.cloud && team && project && overview?.projectSetup ? {
    ref: setup, setup: review, w: team, project: project.id, weight: available.find(s => s.id === size)?.weight,
    simulated: overview.local || overview.demo,
  } : undefined;
  function change(patch: Partial<TaskOptions>) {
    const next = { ...options, ...patch };
    if (mismatch && patch.audience && options.cloud && patch.cloud !== false) return error("Reset the Cloud destination before choosing access.");
    if (patch.audience || patch.cloud !== undefined) {
      const scoped = next.cloud || (next.audience && next.audience !== "private");
      next.workspace = scoped ? w?.id : undefined;
      next.user = scoped ? overview?.user.id : undefined;
    }
    if (draft) update(draft.id, { taskOptions: next });
    else setFresh(next);
  }
  function select(active: boolean) {
    if (active && !plan) return;
    const providers = harness && overview?.agents[harness];
    if (active && (!ready || (providers && !providers.some(id => overview?.connections.includes(id))))) {
      return openCloudSettings.emit("accounts");
    }
    if (active && path && !project) {
      return openCloudSettings.emit(local ? { projects: true, name: group?.name, localPath: path, repo } : "workspaceProjects");
    }
    if (active && w && project && (project.audience === "private" || (project.repo && overview && canPublish(overview)))) {
      change({ cloud: true, project: project.id, branch: undefined, size: undefined, audience: "private", users: [] });
      return;
    }
    const audience = active && w && (w.mySharing === "workspace" || w.mySharing === "inherit" && w.defaultSharing === "workspace") ? "workspace" : "private";
    change({ cloud: active, project: active ? project?.id : undefined, branch: undefined, size: undefined, audience, users: [] });
  }
  const problem = options.cloud && !ready ? "This destination is unavailable. Choose a local machine to continue." :
    mismatch ? "Switch back to this task’s workspace or reset its destination." :
    options.audience === "specific" && !options.users?.length ? "Choose members under Access." :
    options.cloud && (!team || !overview || overview.compute === false) ? "Cloud compute is unavailable. Choose a local machine." :
    options.cloud && (path || options.project) && !project ? "Choose a workspace project." :
    launch && review.expectedSetup === undefined ? "Review the project setup before sending." : null;

  async function sentLocal(sessionId: string, message: string) {
    organize(sessionId, options);
    if (!draft) setFresh(current => current === options ? {} : current);
    if (!local || !options.workspace || options.audience === "private") return;
    try {
      await publishTask(sessionId, message, options);
      await loadOverview();
    } catch (e) { error("Couldn’t sync this local task. " + (e as Error).message); }
  }

  async function sendCloud(name: string, harness: string, settings: object) {
    if (sending.current || !ready || !team || !overview || problem) return false;
    const providers = overview.agents[harness];
    if (!providers) { error("Choose an agent supported by this Cloud workspace."); return false; }
    const modelProvider = providers.find(p => overview.connections.includes(p));
    if (!modelProvider) { openCloudSettings.emit("accounts"); return false; }
    if (!available.some(s => s.id === size)) { error("Choose an available machine size."); return false; }
    const extras = launch && setup.current?.();
    if (launch && !extras) return false;
    sending.current = true;
    setPending(true);
    try {
      const { id } = await request<{ id: string }>("create", {
        workspace: team.id, kind: "task", name, harness, modelProvider, size, project: project?.id,
        branch: project?.repo ? options.branch?.trim() ?? project.branch ?? pushed?.defaultBase : undefined, audience: options.audience, users: options.users ?? [],
        labels: sharedLabels(options), ...settings, ...extras,
      });
      organize(id, options);
      if (!draft) setFresh(current => current === options ? {} : current);
      await loadOverview().catch(() => error("Task started. Refresh Cloud machines to open it."));
      if (onStarted) onStarted(id); else cloudDialog.emit({ machine: id });
      return true;
    } catch (e) { error((e as Error).message); return false; }
    finally { sending.current = false; setPending(false); }
  }
  return { options, overview, team, project, pushed, change, sentLocal, sendCloud, launch, reset: () => setFresh({}),
    held: pending ? "Starting Cloud task…" : problem, destination: { active: ready && !!options.cloud, select,
      projectName: ready && options.cloud ? project?.name || project?.repo : undefined,
      repo: ready && options.cloud && options.audience === "private" && project?.repo && overview && canPublish(overview) ? project.repo : undefined,
      pick: (id: string) => change({ cloud: true, project: id, branch: undefined, size: undefined, audience: "private", users: [] }) } };
}
