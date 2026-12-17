import type { ReactNode } from "react";
import type { PreviewHomeRowProps } from "@/components/WorkspacePreview";
import { RowAge, ThreadContent, ThreadPull } from "@/components/sidebar/ThreadContent";
import { prStateLabel } from "@/components/PrStateIcon";
import { basename } from "@/lib/format";
import { serverOfPath } from "@/lib/transport";
import type { Project } from "@/types/events";
import { ThreadActivity } from "./ThreadActivity";

export function WorkspaceHomeRow({ kind, session, status, asking, pr, onClick, project, machine, machineIcon }: PreviewHomeRowProps & {
  project?: Project | null;
  machine: string;
  machineIcon: ReactNode;
}) {
  const { sessionId, projectPath, modified } = session;
  const name = project?.name || basename(projectPath);
  const pull = pr && <ThreadPull pr={pr} />;
  const checks = pr?.state === "OPEN" && pr.checksState === "RUNNING" ? "Checks running"
    : pr?.state === "OPEN" && pr.checksState === "FAILING" ? "Checks failing"
    : pr && prStateLabel(pr);
  return (
    <button type="button" onClick={onClick}
      className="relative flex w-full cursor-pointer items-center rounded-md px-2.5 py-1.5 text-left outline-none hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring/50">
      {(asking || status === "completed") && <span role="img" aria-label={asking ? "Waiting for you" : "Unread"}
        className={`absolute left-0.5 h-1.5 w-0.5 rounded-full ${asking ? "bg-accent-command" : "bg-accent-add"}`} />}
      <ThreadContent name={name} project={project}
        preview={kind === "pr" && checks ? `${name} · ${checks}` : undefined}
        harness={session.harness} server={serverOfPath(session.cwd)} machine={machine}
        machineIcon={machineIcon}
        pinned={kind === "thread" && session.pinned}
        title={<span className="thread-fade min-w-0 flex-1 text-sm leading-5">{session.title}</span>}
        status={kind === "pr" ? pull : asking || status === "in_progress"
          ? <ThreadActivity sessionId={sessionId} state={asking ? "waiting" : "working"} label={asking ? "Waiting" : "Working"} />
          : <time dateTime={modified} className="shrink-0 text-xs text-muted-foreground/75"><RowAge iso={modified} /></time>}
        pull={kind === "thread" && pull} />
    </button>
  );
}
