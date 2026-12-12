import { useEffect, useMemo, useRef, useState } from "react";

import PinnedSummary from "@/components/PinnedSummary";
import { useChanges } from "@/hooks/useChanges";
import { usePullRequest } from "@/hooks/usePullRequest";
import type { PaneState } from "@/hooks/useSessions";
import { useWorkStatus } from "@/hooks/useWorkStatus";
import { changeRange, lastToolResult } from "@/lib/changes";
import { contextUsageOf } from "@/lib/contextUsage";
import { summarySources } from "@/lib/pinnedSummary";
import { sessionBranch } from "@/lib/pr";
import { buildTranscript } from "@/lib/transcript";
import { usePaneSession } from "@/lib/sessionStore";
import type { AgentEvent, Harness, SessionIndexItem } from "@/types/events";

type Tab = "changes" | "pr" | "more";
const NO_EVENTS: AgentEvent[] = [];

/**
 * The pinned summary of a canvas chat, for the canvas inspector under Page (CBN-348). A
 * conversation with nothing sent yet has no session behind it, so it shows its workspace alone.
 */
export function CanvasSummary({ sessionId, draft, item, pane, project, projectName, environment, harness, ensureLoaded, onOpen, onManageSources }: {
  sessionId: string;
  draft: boolean;
  item: SessionIndexItem | undefined;
  pane: PaneState;
  /// The canvas's project, where a draft conversation will run.
  project: string;
  projectName: string;
  environment: string;
  harness: Harness;
  ensureLoaded: (sessionId: string) => unknown;
  onOpen: (tab: Tab) => void;
  onManageSources?: () => void;
}) {
  if (draft || !item) {
    return <PinnedSummary key={sessionId} sessionId={sessionId} project={projectName} cwd={project} environment={environment}
      branch={null} worktree={null} harness={harness} changes={null} changesLoading={false} changesError={null}
      prs={[]} prsLoading={false} prsError={null} subagents={[]} busy={false} liveTaskIds={pane.liveTaskIds}
      sources={[]} context={null} open={false} inline sections={["workspace"]} onOpen={() => {}} />;
  }
  return <LiveSummary key={sessionId} sessionId={sessionId} item={item} pane={pane} projectName={projectName}
    environment={environment} ensureLoaded={ensureLoaded} onOpen={onOpen} onManageSources={onManageSources} />;
}

/** The same reads `App` makes for the selected session, made here for the canvas chat's. */
function LiveSummary({ sessionId, item, pane, projectName, environment, ensureLoaded, onOpen, onManageSources }: {
  sessionId: string;
  item: SessionIndexItem;
  pane: PaneState;
  projectName: string;
  environment: string;
  ensureLoaded: (sessionId: string) => unknown;
  onOpen: (tab: Tab) => void;
  onManageSources?: () => void;
}) {
  const { busy, liveTaskIds } = pane;
  const session = usePaneSession(pane.session);
  const loaded = !!session;
  // Again whenever eviction takes the transcript back, which it may for a session not on screen.
  useEffect(() => {
    if (!loaded) void ensureLoaded(sessionId);
  }, [sessionId, loaded, ensureLoaded]);
  const events = session?.events ?? NO_EVENTS;
  const cwd = session?.cwd ?? item.cwd;
  const { subagents, todos } = useMemo(() => buildTranscript(events, busy, liveTaskIds), [events, busy, liveTaskIds]);
  const { status: workStatus } = useWorkStatus(cwd, busy);
  const branch = sessionBranch(session ?? item, workStatus?.branch, workStatus?.defaultBranch);
  const pullRequests = usePullRequest(cwd, branch, true);

  // A turn ending is what moves the diff's frozen end and the pull requests, as in `App`.
  const [turnsEnded, setTurnsEnded] = useState(0);
  const wasBusy = useRef(busy);
  const refreshPrs = pullRequests.refresh;
  useEffect(() => {
    const was = wasBusy.current;
    wasBusy.current = busy;
    if (!was || busy) return;
    refreshPrs();
    setTurnsEnded((n) => n + 1);
  }, [busy, refreshPrs]);

  const { baseline, head, previous } = useMemo(() => changeRange(events, session?.tailBaseline), [events, session?.tailBaseline]);
  const lastTool = useMemo(() => lastToolResult(events), [events]);
  const current = useChanges(cwd, baseline, head, `${lastTool}:${turnsEnded}`, true, busy);
  // A turn that has written nothing yet shows the last one that did, as the chat's summary does.
  const currentEmpty = head ? current.changes?.files.length === 0 : !current.changes?.files.length;
  const earlier = useChanges(cwd, previous?.baseline ?? null, previous?.head ?? null, String(turnsEnded), currentEmpty, false);
  const changes = earlier.changes && !current.error && currentEmpty ? earlier : current;

  const sources = useMemo(() => summarySources(events), [events]);
  const context = useMemo(() => contextUsageOf(events), [events]);
  return <PinnedSummary sessionId={sessionId} project={projectName} cwd={cwd} environment={environment}
    branch={branch} worktree={session?.worktreeName ?? item.worktreeName} harness={session?.harness ?? item.harness}
    changes={changes.changes} changesLoading={changes.loading} changesError={changes.error}
    prs={pullRequests.prs} prsLoading={pullRequests.loading} prsError={pullRequests.error}
    subagents={subagents} todos={todos} busy={busy} liveTaskIds={liveTaskIds} sources={sources} context={context}
    open inline onOpen={onOpen} onManageSources={onManageSources} />;
}
