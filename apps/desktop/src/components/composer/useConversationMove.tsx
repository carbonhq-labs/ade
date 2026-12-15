import { useEffect, useState } from "react";
import { useCloud } from "@/hooks/useCloud";
import { continuationProject, otherCheckouts } from "@/lib/continueSession";
import { canLinkTo, machinesOf, remoteOf, type MachineProject } from "@/lib/projectMachines";
import { useServers } from "@/lib/servers";
import { LOCAL, serverOfPath } from "@/lib/transport";
import { managedCloud } from "@/lib/workspaceCloud";
import type { Harness, Project } from "@/types/events";
import { describeMachine } from "@/components/projects/Machine";
import AttachProjectDialog from "./AttachProjectDialog";
import CloudSetup from "./CloudSetup";
import { MoveProgress, type MachineChoice, type MachineMenu } from "./ConversationMachine";

type Options = {
  source: { sessionId: string; projectPath: string; archived: boolean } | null;
  harness: Harness;
  projects: MachineProject[];
  busy: boolean;
  moving: { source: string; name: string; stage: string } | null;
  continueSession: (path: string, cloud?: { server: string; branch: string }, name?: string) => Promise<void>;
  mergeProjects: (server: string, list: Project[]) => void;
  settings: () => void;
};

export function useConversationMove({ source, harness, projects, busy, moving, continueSession, mergeProjects, settings }: Options) {
  const servers = useServers();
  const [link, setLink] = useState<string | null>(null);
  const path = source?.projectPath ?? "";
  const server = serverOfPath(path);
  const project = continuationProject(projects, path);
  const members = projects.flatMap(machinesOf);
  const cloud = useCloud(source ? path : null, null, members, harness, mergeProjects, source?.sessionId);
  const ready = cloud.state?.ready;
  useEffect(() => {
    if (!ready || busy || moving) return;
    const prepared = cloud.take();
    if (prepared) void continueSession(prepared.path, prepared);
  }, [ready, busy, moving, cloud, continueSession]);

  const choices: MachineChoice[] = project ? otherCheckouts(project, server).map(checkout => {
    const device = describeMachine(checkout.path, servers);
    return {
      name: device.name, local: serverOfPath(checkout.path) === LOCAL,
      detail: device.wake ? "Wake and continue" : device.note ?? undefined,
      disabled: !!device.disabled && !device.wake,
      select: name => void continueSession(checkout.path, undefined, name),
    };
  }) : [];
  if (project && server === LOCAL && !managedCloud && remoteOf(project)?.startsWith("github.com/")) {
    choices.push({ name: "Cloud", detail: "Fresh machine · Uses credits", select: () => cloud.start(path) });
  }
  const available = [LOCAL, ...servers.filter(s => s.status === "connected" && !s.id.startsWith("cloud-")).map(s => s.id)];
  const canLink = project && canLinkTo(project, projects) &&
    available.some(id => !machinesOf(project).some(p => serverOfPath(p.path) === id));
  const active = moving?.source === source?.sessionId ? moving : null;
  const progress = active?.stage ?? (cloud.state && !cloud.state.error ? "Setting up" : undefined);
  const menu: MachineMenu = {
    choices, settings, progress, link: canLink && source ? () => setLink(source.sessionId) : undefined,
    blocked: !source ? "Open the conversation to move it." : busy ? "Wait for this turn to finish before moving." : source?.archived ? "Unarchive this conversation to move it."
      : moving && !active ? "Another conversation is moving." : undefined,
  };
  const pending = active ? <MoveProgress name={active.name} /> : cloud.state && <CloudSetup cloud={cloud} />;
  const dialog = project && link && link === source?.sessionId && <AttachProjectDialog open onClose={() => setLink(null)}
    initialServer={server} projects={members} linkTo={project} onAttached={mergeProjects} />;
  return { menu, pending, dialog, progress };
}
