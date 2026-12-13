import { useLayoutEffect, useRef, useState } from "react";
import { Check, ChevronDown, ChevronRight, Folder, FolderPlus, Link2 } from "lucide-react";
import { Popover } from "radix-ui";
import ProfileIcon from "@/components/ProfileIcon";
import ShortcutKeys from "@/components/ShortcutKeys";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { serverName } from "@/lib/servers";
import { LOCAL, serverOfPath } from "@/lib/transport";
import { focusComposer } from "@/lib/composerFocus";
import { projectAppearance } from "@/lib/projectAppearance";
import { cn } from "@/lib/utils";
import type { Project } from "@/types/events";
import { MachineAction, type Machine } from "./Machine";

export type DestinationOption = {
  project: Project;
  machines: Machine[];
  preferred: string;
  canLink: boolean;
};

type Props = {
  headline?: boolean;
  options: DestinationOption[];
  value: string | null;
  open: boolean;
  onOpen: (open: boolean) => void;
  onPick: (path: string) => void;
  onAttach: () => void;
  onLink: (project: Project) => void;
};

// The headline's project name: dotted at rest, solid while hovered, open or
// focused, since a ring around a word mid-sentence read as a stray box. 1.2px,
// since 1px dots at this size blur into a line.
const HEADLINE_TRIGGER =
  "cursor-pointer underline decoration-dotted decoration-[1.2px] underline-offset-[0.22em] decoration-muted-foreground/60 transition-colors outline-none hover:text-muted-foreground hover:decoration-solid focus-visible:decoration-solid focus-visible:decoration-foreground aria-expanded:text-muted-foreground aria-expanded:decoration-solid";

const row = "flex h-8 w-full min-w-0 items-center gap-2 rounded-full px-2.5 text-left text-ui hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring outline-none";
const selected = "bg-foreground/[0.065] font-medium text-foreground hover:bg-foreground/[0.065] dark:bg-foreground/10";
const heading = "flex h-7 items-center px-2.5 text-xs font-medium text-muted-foreground";

export default function ProjectDestination({ headline, options, value, open, onOpen, onPick, onAttach, onLink }: Props) {
  const currentRow = useRef<HTMLButtonElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [offset, setOffset] = useState(4);
  const [browsing, setBrowsing] = useState<string | null>(null);
  const picked = options.find((o) => o.machines.some((m) => m.path === value));
  const device = picked?.machines.find((m) => m.path === value);
  const current = options.find((o) => o.project.path === browsing) ?? picked ?? options[0];
  const active = picked === current ? value : current?.preferred;

  useLayoutEffect(() => {
    const button = trigger.current;
    const toolbar = button?.closest("[data-composer-toolbar]");
    if (!button || !toolbar || !open) return;
    const measure = () => setOffset(4 + toolbar.getBoundingClientRect().bottom - button.getBoundingClientRect().bottom);
    const observer = new ResizeObserver(measure);
    observer.observe(toolbar);
    measure();
    return () => observer.disconnect();
  }, [open]);

  if (!current) return (
    <Button type="button" variant="ghost" size="sm" onClick={onAttach} className="gap-1.5 px-1.5 text-ui text-muted-foreground">
      <FolderPlus />Attach project
    </Button>
  );

  return (
    <Popover.Root open={open} onOpenChange={(next) => {
      if (next) setBrowsing(null);
      onOpen(next);
    }}>
      <Tooltip>
        <TooltipTrigger asChild>
          <Popover.Trigger asChild>
            {headline ? (
              <button ref={trigger} type="button" className={HEADLINE_TRIGGER} title={device?.label}>
                {picked?.project.name}
                {device && serverOfPath(device.path) !== LOCAL && (
                  <span className="text-muted-foreground/50">-{device.name}</span>
                )}
              </button>
            ) : (
              <Button ref={trigger} type="button" variant="ghost" size="sm"
                aria-label={device ? `Project and machine, ${picked?.project.name}, ${device.name}` : "Select project"}
                className="min-w-0 max-w-56 shrink gap-1.5 px-1.5 text-ui text-muted-foreground aria-expanded:bg-foreground/[0.065] aria-expanded:text-foreground">
                <Folder className="size-3.5 fill-current" />
                <span className="truncate">{picked?.project.name ?? "Select project"}</span>
                {device && <>
                  <ChevronRight className="size-3" />
                  <device.icon className="size-3.5" />
                  <span className="truncate">{device.name}</span>
                </>}
                <ChevronDown className="size-3" />
              </Button>
            )}
          </Popover.Trigger>
        </TooltipTrigger>
        {!open && (device || options.length > 1) && <TooltipContent className="flex flex-col items-start gap-1">
          {device && <span className="max-w-72 truncate">{device.label}</span>}
          {options.length > 1 && <span className="flex items-center gap-2">Next project <ShortcutKeys ids={["project.next"]} /></span>}
        </TooltipContent>}
      </Tooltip>
      <Popover.Portal>
        <Popover.Content align="start" sideOffset={offset} collisionPadding={10} aria-label="Project and machine"
          onCloseAutoFocus={headline ? (event) => {
            event.preventDefault();
            focusComposer();
          } : undefined}
          onOpenAutoFocus={(event) => {
            if (!currentRow.current) return;
            event.preventDefault();
            currentRow.current.focus();
          }}
          onFocusOutside={(event) => {
            if (event.target instanceof Element && event.target.matches('[role="textbox"]')) event.preventDefault();
          }}
          className="z-50 grid max-h-[var(--radix-popover-content-available-height)] w-[497px] max-w-[calc(100vw-20px)] grid-cols-[40%_60%] overflow-y-auto rounded-xl bg-popover text-popover-foreground shadow-lg ring-1 ring-foreground/10 backdrop-blur-xl max-[440px]:grid-cols-1 sm:overflow-hidden">
          <section className="min-w-0 overflow-y-auto border-r border-border px-1.5 py-[5px] max-[440px]:border-r-0">
            <h2 className={heading}>Project</h2>
            <div className="space-y-0.5">
              {options.map((option) => (
                <button key={option.project.path} type="button" aria-pressed={option === current}
                  ref={option === current ? currentRow : undefined}
                  aria-label={serverOfPath(option.project.path) === LOCAL ? option.project.name : `${option.project.name}-${serverName(serverOfPath(option.project.path))}`} title={option.machines[0].label} onClick={() => setBrowsing(option.project.path)}
                  className={cn(row, option === current && selected)}>
                  <ProfileIcon appearance={projectAppearance(option.project)} className="size-4" />
                  <span className="flex-1 truncate">
                    {option.project.name}
                    {/* As the sidebar heading marks it, so two projects of one name stay apart. */}
                    {serverOfPath(option.project.path) !== LOCAL && (
                      <span className="text-muted-foreground/50">-{serverName(serverOfPath(option.project.path))}</span>
                    )}
                  </span>
                  {option === current && <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />}
                </button>
              ))}
              <button type="button" className={row} onClick={() => { onOpen(false); onAttach(); }}>
                <FolderPlus className="size-4 text-muted-foreground" />Attach project
              </button>
            </div>
          </section>
          <section key={current.project.path} className="min-w-0 overflow-y-auto px-1.5 py-[5px]">
            <h2 className={heading}>Run on</h2>
            <div className="space-y-0.5">
              {current.machines.map((machine) => {
                const checked = machine.path === active;
                return (
                  <div key={machine.path}>
                    <div className={cn("flex flex-wrap items-center rounded-full", checked && selected)}>
                      <button type="button" disabled={machine.disabled} aria-pressed={checked}
                        className={cn(row, "flex-1 disabled:cursor-default disabled:hover:bg-transparent", checked && "hover:bg-transparent")}
                        onClick={() => { onOpen(false); onPick(machine.path); }}>
                        <machine.icon className="size-4 shrink-0" />
                        <span className="max-w-28 truncate font-medium">{machine.name}</span>
                        <span className="flex-1 truncate text-xs font-normal text-muted-foreground" title={machine.label}>{machine.label}</span>
                        {checked && <Check className="size-4 shrink-0" />}
                      </button>
                      <MachineAction machine={machine} />
                    </div>
                    {machine.reason && <p className="px-2.5 py-1 text-xs break-words text-destructive">{machine.reason}</p>}
                  </div>
                );
              })}
              {current.canLink && <button type="button" className={row} onClick={() => { onOpen(false); onLink(current.project); }}>
                <Link2 className="size-4 text-muted-foreground" />Link another machine
              </button>}
            </div>
          </section>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
