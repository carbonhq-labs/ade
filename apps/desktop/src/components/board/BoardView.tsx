import type { ReactNode } from "react";

import type { BoardOverview } from "@/lib/board/types";
import type { BoardLink } from "./BoardPostRow";
import { BOARD_LABELS, type BoardRoute } from "./BoardSidebar";
import { BoardState } from "./BoardState";
import BoardTasksView from "./tasks/BoardTasksView";
import type { TaskLooks } from "./tasks/TaskParts";
import { BoardCrossChannelView, type BoardViewAtom } from "./views/BoardCrossChannelView";

export function BoardView({ route, onThread, overview, atoms, onLink, taskLooks, error, loading, offline, refresh, onSettings, channel }: {
  route: BoardRoute;
  onThread: (id?: string) => void;
  overview?: BoardOverview;
  atoms: readonly BoardViewAtom[];
  onLink?: (link: BoardLink) => void;
  error?: string | null;
  loading?: boolean;
  offline?: boolean;
  refresh: () => void;
  onSettings: () => void;
  taskLooks?: TaskLooks;
  channel: (path: string, thread: string | undefined) => ReactNode;
}) {
  if (offline) return <BoardState kind="offline" onRetry={refresh} />;
  if (overview?.state === "off") return <BoardState kind="off" onSettings={onSettings} />;
  if (error || overview?.state === "error") return <BoardState kind="error" detail={error || overview?.detail || "Board couldn’t read its messages."} onRetry={refresh} />;
  if (!overview && loading) return <BoardState kind="loading" title={route.kind === "channel" ? route.path : BOARD_LABELS[route.kind]} />;

  switch (route.kind) {
    case "channel": return channel(route.path, route.thread);
    case "tasks": return <BoardTasksView looks={taskLooks}
      onOpenRun={onLink && ((target) => onLink({ kind: "run", label: "Open run", target }))}
      onOpenSession={onLink && ((target) => onLink({ kind: "session", label: "Open session", target }))}
      onOpenLink={onLink} />;
    case "inbox":
    case "threads":
    case "mentions":
      return <BoardCrossChannelView key={route.kind} view={route.kind} threadId={route.thread} onThread={onThread} overview={overview} atoms={atoms} onOpenLink={onLink} />;
  }
}
