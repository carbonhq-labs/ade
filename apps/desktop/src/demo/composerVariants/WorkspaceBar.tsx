import { useState } from "react";
import { Check, ChevronDown, Cloud, Database, Folder, Laptop } from "lucide-react";
import { Popover } from "radix-ui";
import ProfileIcon from "@/components/ProfileIcon";
import ProjectMenu from "@/components/projects/ProjectMenu";
import { projectAppearance } from "@/lib/projectAppearance";
import AttachProjectDialog from "@/components/composer/AttachProjectDialog";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { appendToDraft } from "@/hooks/useDraft";
import { focusComposerEnd } from "@/lib/composerFocus";
import { LOCAL_MACHINE } from "@/lib/platform";
import type { Project } from "@/types/events";
import { draftKey } from "./fixtures";

type Destination = {
  projects: Project[];
  path: string;
  selectProject: (path: string) => void;
  onAttach: (projects: Project[]) => void;
  cloud: boolean;
  setCloud: (value: boolean) => void;
};

export function ProjectControls({ projects, path, selectProject, onAttach, cloud, setCloud }: Destination) {
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState(false);
  const current = projects.find(p => p.path === path) ?? null;
  const name = current?.name;
  const mark = (project: Project) => <ProfileIcon appearance={projectAppearance(project)} className="size-3.5" />;
  const machine = cloud ? "Cloud" : LOCAL_MACHINE;
  return (
    <>
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger type="button" className="destination-picker"
          aria-label={name ? `Switch projects, ${name}` : "Choose project"}>
          {current ? mark(current) : <Folder />}<span className="truncate">{name ?? "Choose project"}</span>
          {current && <ChevronDown />}
        </Popover.Trigger>
        {open && <ProjectMenu items={projects} current={current} icon={mark}
          onPick={project => { setOpen(false); selectProject(project?.path ?? ""); }}
          onCreate={() => { setOpen(false); setAdding(true); }} />}
      </Popover.Root>
      <AttachProjectDialog open={adding} onClose={() => setAdding(false)} initialServer="local"
        projects={projects} onAttached={(_, list) => onAttach(list)} />
      {name && <>
        <DropdownMenu>
          <DropdownMenuTrigger type="button" className="destination-picker" aria-label={`Switch machine, ${machine}`}>
            {cloud ? <Cloud /> : <Laptop />}{machine}
            <ChevronDown />
          </DropdownMenuTrigger>
          <DropdownMenuContent className="w-[303px]" side="top" align="start" collisionPadding={8}>
            <DropdownMenuLabel>Machine</DropdownMenuLabel>
            <DropdownMenuItem onSelect={() => setCloud(true)}><Cloud />Cloud{cloud && <Check className="ml-auto" />}</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => setCloud(false)}><Laptop />{LOCAL_MACHINE}{!cloud && <Check className="ml-auto" />}</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <button type="button" className="project-setup" onClick={() => {
          appendToDraft(draftKey, `Set up ${name} for this project. Check the dependencies, write the initialization and startup scripts, and test the build before activating the environment.`);
          focusComposerEnd();
        }}><Database />Ask Carbon to set up</button>
      </>}
    </>
  );
}
