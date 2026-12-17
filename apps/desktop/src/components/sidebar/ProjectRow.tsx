import { useEffect, useRef, useState } from "react";
import { HoverCard } from "radix-ui";
import { Archive, Ellipsis, Folder, Pin, PinOff, Settings, SquarePen, X } from "lucide-react";
import Orb from "@/components/Orb";
import { useWarmHoverCard } from "@/hooks/useWarmHoverCard";
import ProfileIcon from "@/components/ProfileIcon";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Kbd } from "@/components/ui/kbd";
import OfflineMark from "@/components/sidebar/OfflineMark";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { projectAppearance } from "@/lib/projectAppearance";
import { machinesOf, sharedProject } from "@/lib/projectMachines";
import type { Machine } from "@/components/projects/Machine";
import ProjectCard from "@/components/projects/ProjectCard";
import type { ProjectMark } from "@/lib/sessionGroups";
import { cn } from "@/lib/utils";
import type { Offline } from "@/lib/wake";
import type { Project } from "@/types/events";

/// What a project row can do. Absent on the Other row, which is no project.
export type ProjectActions = {
  onNewChat: () => void;
  onEdit: () => void;
  onTogglePin: () => void;
  /// Absent while no chat in the project could be settled.
  onArchiveChats?: () => void;
  onRemove: () => void;
};

/// A project in the sidebar: its mark and name, opening and closing the chats
/// under it. A closed row carries the strongest mark of its chats, so a question
/// waiting inside is never hidden by the fold.
///
/// Hovering it opens a card with the chat count and the folders; its own ⋯ and
/// pencil sit on the right under the cursor, as a session row's controls do.
export default function ProjectRow({
  detailed,
  project,
  label,
  server,
  offline,
  open,
  onToggle,
  onDragStart,
  dropPinned,
  mark,
  chats,
  actions,
  machines,
}: {
  detailed?: boolean;
  /// `null` for the Other run.
  project: Project | null;
  label: string;
  /// A remote project's server, drawn as a dimmer `-name` suffix.
  server: string | null;
  /// Why the server cannot answer, drawn at the row's end. Null while it can.
  offline: Offline | null;
  open: boolean;
  onToggle: () => void;
  dropPinned?: boolean;
  onDragStart?: React.PointerEventHandler<HTMLDivElement>;
  mark: ProjectMark | null;
  /// How many chats the live list holds here, for the hover card.
  chats: number;
  actions?: ProjectActions;
  machines: Machine[];
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const card = useWarmHoverCard();

  const row = (
    <div
      role="button"
      tabIndex={0}
      aria-expanded={open}
      onPointerDown={(e) => {
        card.onOpenChange(false);
        onDragStart?.(e);
      }}
      onClick={onToggle}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onToggle();
        }
      }}
      data-state={menuOpen ? "open" : undefined}
      className={cn(
        "group relative flex min-h-7 w-full cursor-pointer items-center gap-2 rounded-md pr-0.5 pl-2 select-none",
        "text-sidebar-foreground/80 hover:bg-sidebar-accent/50 data-[state=open]:bg-sidebar-accent/50",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring",
        onDragStart && "cursor-grab touch-none",
        offline && "opacity-50",
      )}
    >
      {!detailed && (project ? (
        <ProfileIcon appearance={projectAppearance(project)} className="size-4" />
      ) : (
        <Folder className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
      ))}
      <span className={cn("min-w-0 flex-1 truncate", detailed ? "text-xs text-muted-foreground/75" : "text-ui")}>
        {label}
        {machines.length > 1
          ? <span className="ml-1.5 text-xs text-muted-foreground">{machines.length} machines</span>
          : server !== null && <span className="text-muted-foreground/40">-{server}</span>}
      </span>
      {offline && <OfflineMark offline={offline} focusable />}

      {/* Only while closed: open, every chat below says it for itself. */}
      {!open && mark && (
        <span className="flex shrink-0 items-center pr-1 transition-opacity duration-150 row-reached:opacity-0">
          {mark === "working" ? (
            <Orb state="working" label="Working" />
          ) : (
            <span
              role="img"
              aria-label={mark === "asking" ? "Waiting for you" : "Unread"}
              className={cn("size-1.5 rounded-full", mark === "asking" ? "bg-accent-command" : "bg-accent-add")}
            />
          )}
        </span>
      )}

      {dropPinned !== undefined && dropPinned !== project?.pinned && (
        <span className="shrink-0 pr-1 text-muted-foreground">
          {dropPinned ? <Pin className="size-3.5" aria-label="Pin project" /> : <PinOff className="size-3.5" aria-label="Unpin project" />}
        </span>
      )}
      {actions && dropPinned === undefined && (
        <div className="pointer-events-none absolute inset-y-0 right-0.5 flex items-center gap-0.5 opacity-0 transition-opacity duration-150 row-reached:pointer-events-auto row-reached:opacity-100">
          <ProjectMenu
            project={project!}
            actions={actions}
            open={menuOpen}
            onOpenChange={(next) => {
              setMenuOpen(next);
              if (next) card.onOpenChange(false);
            }}
          />
          <Tooltip delayDuration={600}>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={`New chat in ${label}`}
                className="text-muted-foreground"
                onClick={(e) => {
                  e.stopPropagation();
                  actions.onNewChat();
                }}
              >
                <SquarePen />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top">New chat</TooltipContent>
          </Tooltip>
        </div>
      )}
    </div>
  );

  if (!project || !actions) return row;

  return (
    <HoverCard.Root
      open={card.open && !menuOpen}
      onOpenChange={card.onOpenChange}
      openDelay={0}
      closeDelay={150}
    >
      {/* Hover only: a click focuses the row, and Radix opens on focus too. */}
      <HoverCard.Trigger asChild onFocus={(e) => e.preventDefault()} onPointerLeave={card.onTriggerLeave}>
        {row}
      </HoverCard.Trigger>
      <HoverCard.Portal>
        <HoverCard.Content
          ref={card.cardRef}
          side="right"
          align="start"
          sideOffset={8}
          collisionPadding={12}
          className="z-50 w-80 rounded-xl bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-foreground/10 backdrop-blur-xl data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0"
        >
          <ProjectCard project={sharedProject(project)} chats={chats} machines={machines}
            onTogglePin={actions.onTogglePin} onEdit={actions.onEdit} />
        </HoverCard.Content>
      </HoverCard.Portal>
    </HoverCard.Root>
  );
}

/// The row's ⋯ menu. Pin, Edit and Archive chats answer to their first letter
/// while it is open, the keys drawn beside them. Remove asks first, in place, the
/// way a session row's Delete does.
function ProjectMenu({
  project,
  actions,
  open,
  onOpenChange,
}: {
  project: Project;
  actions: ProjectActions;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  useEffect(() => {
    if (open) setConfirming(false);
  }, [open]);
  // A letter fires once the menu has closed, so focus lands back on the row
  // before an Edit dialog takes it.
  const pending = useRef<(() => void) | null>(null);

  const keys: Record<string, (() => void) | undefined> = {
    p: actions.onTogglePin,
    e: actions.onEdit,
    a: actions.onArchiveChats,
  };

  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange} modal={false}>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="Project actions"
          className="text-muted-foreground"
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
        >
          <Ellipsis />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className="w-48"
        onClick={(e) => e.stopPropagation()}
        onCloseAutoFocus={() => {
          const run = pending.current;
          pending.current = null;
          run?.();
        }}
        onKeyDown={(e) => {
          if (confirming || e.metaKey || e.ctrlKey || e.altKey) return;
          const run = keys[e.key.toLowerCase()];
          if (!run) return;
          // Held back from Radix's typeahead, which would only move focus.
          e.preventDefault();
          pending.current = run;
          onOpenChange(false);
        }}
      >
        {confirming ? (
          <>
            <p className="px-1.5 py-1 text-ui text-muted-foreground">
              Remove {project.name}? Its chats stay.
            </p>
            <div className="mt-1 flex gap-1">
              <DropdownMenuItem className="flex-1 justify-center text-ui">Cancel</DropdownMenuItem>
              <DropdownMenuItem
                variant="destructive"
                onSelect={actions.onRemove}
                className="flex-1 justify-center bg-destructive/10 text-ui"
              >
                Remove
              </DropdownMenuItem>
            </div>
          </>
        ) : (
          <>
            <DropdownMenuItem className="text-ui" onSelect={() => (pending.current = actions.onTogglePin)}>
              {project.pinned ? <PinOff /> : <Pin />}
              {project.pinned ? "Unpin" : "Pin"}
              <Kbd className="ml-auto">P</Kbd>
            </DropdownMenuItem>
            <DropdownMenuItem className="text-ui" onSelect={() => (pending.current = actions.onEdit)}>
              <Settings />
              Edit
              <Kbd className="ml-auto">E</Kbd>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              className="text-ui"
              disabled={!actions.onArchiveChats}
              onSelect={() => (pending.current = actions.onArchiveChats ?? null)}
            >
              <Archive />
              Archive chats
              <Kbd className="ml-auto">A</Kbd>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              variant="destructive"
              className="text-ui"
              onSelect={(e) => {
                if (machinesOf(project).length > 1) {
                  pending.current = actions.onRemove;
                  return;
                }
                e.preventDefault();
                setConfirming(true);
              }}
            >
              <X />
              {machinesOf(project).length > 1 ? "Unlink machine…" : "Remove project"}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
