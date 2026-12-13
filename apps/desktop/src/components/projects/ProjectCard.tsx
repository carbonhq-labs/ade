import { useRef, useState } from "react";
import { Folder, Pin, Settings, type LucideIcon } from "lucide-react";
import ProfileIcon from "@/components/ProfileIcon";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { projectAppearance } from "@/lib/projectAppearance";
import { projectFolders, shortFolder } from "@/lib/projectFolders";
import { MachineAction, type Machine } from "@/components/projects/Machine";
import type { Project } from "@/types/events";
import { readablePath } from "@/lib/transport";

type Props = {
  project: Project;
  machines: Machine[];
  chats: number;
  onTogglePin: () => void;
  onEdit: () => void;
};

function CardAction({ label, icon: Icon, pressed, onClick }: {
  label: string;
  icon: LucideIcon;
  pressed?: boolean;
  onClick: () => void;
}) {
  return (
    <Tooltip delayDuration={500}>
      <TooltipTrigger asChild>
        <Button type="button" size="icon-sm" variant="ghost" aria-label={label}
          aria-pressed={pressed} onClick={onClick}
          className="text-muted-foreground transition-[scale,background-color,color] duration-150 ease-out aria-pressed:text-foreground active:not-aria-[haspopup]:translate-y-0 motion-safe:active:scale-[0.96]">
          <Icon className="size-4" strokeWidth={1.75} fill={pressed ? "currentColor" : "none"} />
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

function CardPath({ path, folder = false }: { path: string; folder?: boolean }) {
  const label = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  const display = shortFolder(path);
  const split = folder ? display.replace(/\/+$/, "").lastIndexOf("/") + 1 : display.length;
  return (
    <Tooltip delayDuration={500} open={open} onOpenChange={(next) => {
      const parts = label.current?.children;
      setOpen(next && !!parts && Array.from(parts).some((part) => part.scrollWidth > part.clientWidth));
    }}>
      <TooltipTrigger asChild>
        <span ref={label} className="flex min-w-0 flex-1 items-baseline overflow-hidden whitespace-nowrap">
          <span className="truncate text-xs text-muted-foreground">{display.slice(0, split)}</span>
          {folder && <span className="max-w-full shrink-0 truncate">{display.slice(split)}</span>}
        </span>
      </TooltipTrigger>
      <TooltipContent className="break-all">{path}</TooltipContent>
    </Tooltip>
  );
}

const heading = "flex h-6 items-center px-2.5 text-xs font-medium text-muted-foreground";
const row = "flex h-7 items-center gap-2 px-2.5";

export default function ProjectCard({ project, chats, machines, onTogglePin, onEdit }: Props) {
  return (
    <div className="max-h-[calc(100dvh-2rem)] overflow-y-auto pb-1 text-ui">
      <header className="flex h-10 items-center gap-2 pr-1 pl-2">
        <ProfileIcon appearance={projectAppearance(project)} className="size-5" />
        <h2 className="truncate text-sm font-semibold">{project.name}</h2>
        <span className="shrink-0 text-xs text-muted-foreground">{chats} {chats === 1 ? "chat" : "chats"}</span>
        <div className="ml-auto flex gap-0.5">
          <CardAction label={project.pinned ? "Unpin project" : "Pin project"} icon={Pin}
            pressed={project.pinned} onClick={onTogglePin} />
          <CardAction label="Edit project" icon={Settings} onClick={onEdit} />
        </div>
      </header>
      <section className="rounded-lg bg-muted/50 py-1">
        <h3 className={heading}>Machines</h3>
        <ul aria-label="Machines" className="space-y-0.5">
          {machines.map((machine) => {
            const Icon = machine.icon;
            return (
              <li key={machine.path}>
                <div className="flex min-h-7 flex-wrap items-center gap-x-2 px-2.5">
                  <Icon className="size-4 shrink-0" aria-hidden />
                  <span className="min-w-14 max-w-28 truncate font-medium">{machine.name}</span>
                  <CardPath path={machine.label} />
                  <MachineAction machine={machine} />
                </div>
                {machine.reason && <p className="px-2.5 text-xs break-words text-destructive">{machine.reason}</p>}
              </li>
            );
          })}
        </ul>
      </section>
      <section className="mt-1">
        <h3 className={heading}>Source folders</h3>
        <ul aria-label="Source folders" className="space-y-0.5">
          {projectFolders(project).map((folder, index) => (
            <li key={folder} className={row}>
              <Folder className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.5} aria-hidden />
              <CardPath path={readablePath(folder)} folder />
              {index === 0 && (
                <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">Primary</span>
              )}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
