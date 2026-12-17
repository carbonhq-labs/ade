import { Cloud, Laptop, Pin } from "lucide-react";
import { useSyncExternalStore, type ReactNode } from "react";
import PrStateIcon, { prStateLabel } from "@/components/PrStateIcon";
import { relativeTime } from "@/lib/format";
import type { BranchMark } from "@/lib/pr";
import { cn } from "@/lib/utils";
import AgentIcon from "@/components/AgentIcon";
import ProfileIcon from "@/components/ProfileIcon";
import { acpLabel } from "@/lib/acpAgents";
import { AGENT_NAMES } from "@/lib/model";
import { projectAppearance } from "@/lib/projectAppearance";
import { LOCAL } from "@/lib/transport";
import type { Harness, Project } from "@/types/events";

// One clock for every row's age. Rows are memoized, so "4m" no longer catches
// up as a side effect of App re-rendering; it ticks on its own, and only the
// text re-renders.
const ageListeners = new Set<() => void>();
let ageTimer: ReturnType<typeof setInterval> | undefined;
function subscribeAge(listener: () => void) {
  ageListeners.add(listener);
  ageTimer ??= setInterval(() => ageListeners.forEach((l) => l()), 30_000);
  return () => {
    ageListeners.delete(listener);
    if (ageListeners.size === 0) {
      clearInterval(ageTimer);
      ageTimer = undefined;
    }
  };
}

/// A row's "now", "4m", "3h", kept current while it is on screen.
export function RowAge({ iso }: { iso: string }) {
  return useSyncExternalStore(subscribeAge, () => relativeTime(iso));
}

export function ThreadPull({ pr, checksRunning = pr.state === "OPEN" && pr.checksState === "RUNNING" }: {
  pr: BranchMark;
  checksRunning?: boolean;
}) {
  const label = checksRunning ? "Checks running" : prStateLabel(pr);
  return (
    <span className={cn("flex shrink-0 items-center gap-0.5 text-xs leading-4", checksRunning ? "text-accent-command"
      : pr.state === "MERGED" ? "text-accent-merged" : pr.checksState === "FAILING" ? "text-destructive"
      : pr.isDraft ? "text-muted-foreground" : "text-accent-add")}
      role="img" aria-label={`Pull request #${pr.number}, ${label}` + (pr.additional ? `, ${pr.additional} more on this branch` : "")}>
      <PrStateIcon pr={pr} className="size-3 text-current" />
      #{pr.number}{!!pr.additional && ` +${pr.additional}`}
    </span>
  );
}

function ProjectBadge({ name, project }: { name: string; project?: Project | null }) {
  const appearance = project && projectAppearance(project);
  if (appearance && project?.icon) return <ProfileIcon appearance={appearance} className="size-3.5" />;
  const color = project?.color ? appearance?.color : "teal";
  return (
    <span aria-hidden className="grid size-3.5 shrink-0 place-items-center rounded-[3px] bg-current/10 text-[10px] leading-none font-semibold tracking-tight"
      style={{ color: `var(--profile-${color})` }}>
      {Array.from(name.trim()).slice(0, 2).join("").toUpperCase()}
    </span>
  );
}

export function ThreadContent({
  name, project, preview, harness, server, machine, machineIcon, pinned, title, status, pull,
}: {
  name: string;
  preview?: string;
  project?: Project | null;
  harness?: Harness;
  server?: string;
  machine: string;
  machineIcon?: ReactNode;
  pinned?: boolean;
  title: ReactNode;
  status: ReactNode;
  pull?: ReactNode;
}) {
  const Machine = server === LOCAL ? Laptop : Cloud;
  return (
    <span className="flex min-w-0 flex-1 flex-col gap-1">
      <span className="relative flex h-5 items-center gap-1.5">
        {pinned && <Pin className="size-3 shrink-0 text-muted-foreground" aria-label="Pinned" />}
        {title}
        {status}
      </span>
      <span className="flex h-4 items-center gap-1.5 text-xs leading-4 text-muted-foreground/75">
        <ProjectBadge name={name} project={project} />
        <span className="min-w-0 flex-1 truncate">{preview || name}</span>
        {harness && (
          <span role="img" aria-label={AGENT_NAMES[harness] ?? acpLabel(harness, server)}
            className="shrink-0 text-muted-foreground/55">
            <AgentIcon harness={harness} server={server} className="size-3" />
          </span>
        )}
        {machineIcon ?? <Machine aria-label={machine} className="size-3 shrink-0 text-muted-foreground/55" strokeWidth={1.75} />}
        {pull}
      </span>
    </span>
  );
}

export function ThreadGrip() {
  return (
    <span aria-hidden className="size-3 mr-px shrink-0 bg-[radial-gradient(circle,currentColor_0.8px,transparent_1px)] bg-size-[3px_3px] text-muted-foreground/35" />
  );
}
