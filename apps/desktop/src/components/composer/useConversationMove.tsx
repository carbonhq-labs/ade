import { useState } from "react";
import { continuationProject, otherCheckouts } from "@/lib/continueSession";
import { canLinkTo, machinesOf, type MachineProject } from "@/lib/projectMachines";
import { useServers } from "@/lib/servers";
import { LOCAL, serverOfPath } from "@/lib/transport";
import type { Harness, Project } from "@/types/events";
import { describeMachine } from "@/components/projects/Machine";
import AttachProjectDialog from "./AttachProjectDialog";
import { MoveProgress, type MachineChoice, type MachineMenu } from "./ConversationMachine";

type Options = {
  source: { sessionId: string; projectPath: string; archived: boolean } | null;
  harness: Harness;
  projects: MachineProject[];
  busy: boolean;
  moving: { source: string; name: string; stage: string } | null;
  continueSession: (path: string, prepared?: { server: string; branch: string }, name?: string) => Promise<void>;
  mergeProjects: (server: string, list: Project[]) => void;
  settings: () => void;
};

export function useConversationMove({ source, projects, busy, moving, continueSession, mergeProjects, settings }: Options) {
  const servers = useServers();
  const [link, setLink] = useState<string | null>(null);
  const path = source?.projectPath ?? "";
  const server = serverOfPath(path);
  const project = continuationProject(projects, path);
  const members = projects.flatMap(machinesOf);
  const choices: MachineChoice[] = project ? otherCheckouts(project, server).map(checkout => {
    const device = describeMachine(checkout.path, servers);
    return {
      name: device.name, local: serverOfPath(checkout.path) === LOCAL,
      detail: device.wake ? "Wake and continue" : device.note ?? undefined,
      disabled: !!device.disabled && !device.wake,
      select: name => void continueSession(checkout.path, undefined, name),
    };
  }) : [];
  const available = [LOCAL, ...servers.filter(s => s.status === "connected").map(s => s.id)];
  const canLink = project && canLinkTo(project, projects) &&
    available.some(id => !machinesOf(project).some(p => serverOfPath(p.path) === id));
  const active = moving?.source === source?.sessionId ? moving : null;
  const progress = active?.stage;
  const menu: MachineMenu = {
    choices, settings, progress, link: canLink && source ? () => setLink(source.sessionId) : undefined,
    blocked: !source ? "Open the conversation to move it." : busy ? "Wait for this turn to finish before moving." : source?.archived ? "Unarchive this conversation to move it."
      : moving && !active ? "Another conversation is moving." : undefined,
  };
  const pending = active ? <MoveProgress name={active.name} /> : null;
  const dialog = project && link && link === source?.sessionId && <AttachProjectDialog open onClose={() => setLink(null)}
    initialServer={server} projects={members} linkTo={project} onAttached={mergeProjects} />;
  return { menu, pending, dialog, progress };
}
