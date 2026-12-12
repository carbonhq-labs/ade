import { useState } from "react";
import AttachProjectDialog from "@/components/composer/AttachProjectDialog";
import { describeMachine } from "@/components/projects/Machine";
import ProjectDestination from "@/components/projects/ProjectDestination";
import { machinesOf, preferredPath, type MachineProject } from "@/lib/projectMachines";
import { useServers } from "@/lib/servers";
import { LOCAL, serverOfPath, type ServerId } from "@/lib/transport";
import type { Project } from "@/types/events";

export default function ProjectSelector({
  projects,
  value,
  onSelect,
  onAttached,
  headline = false,
}: {
  projects: MachineProject[];
  headline?: boolean;
  value: string | null;
  onSelect: (path: string) => void;
  onAttached: (server: ServerId, list: Project[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [attaching, setAttaching] = useState(false);
  const [link, setLink] = useState<MachineProject | null>(null);
  const servers = useServers();
  const connected = [LOCAL, ...servers.filter((s) => s.status === "connected").map((s) => s.id)];
  const options = projects.map((project) => {
    const members = machinesOf(project);
    return {
      project,
      machines: members.map((p) => describeMachine(p.path, servers)),
      preferred: preferredPath(project),
      canLink: connected.some((id) => !members.some((p) => serverOfPath(p.path) === id))
        && !projects.some((p) => p !== project && p.space === project.space && p.name === project.name),
    };
  });

  return (
    <>
      <ProjectDestination headline={headline} options={options} value={value} open={open} onOpen={setOpen}
        onPick={onSelect} onAttach={() => setAttaching(true)} onLink={setLink} />
      <AttachProjectDialog
        open={attaching || !!link}
        onClose={() => { setAttaching(false); setLink(null); }}
        initialServer={value ? serverOfPath(value) : LOCAL}
        projects={projects.flatMap(machinesOf)}
        linkTo={link}
        onAttached={onAttached}
      />
    </>
  );
}
