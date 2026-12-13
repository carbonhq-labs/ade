import { useEffect, useMemo, useState } from "react";

import { useAgentRecordsVersion } from "@/lib/agentRecords";
import { invoke, LOCAL } from "@/lib/transport";
import type { TokenActivity } from "@/types/TokenActivity";

/// What every agent on this Mac spent, by hour, narrowed to the working
/// directories `inScope` keeps. Read once per mount and again when the answer
/// on reading agent records changes: the first read after agreeing counts
/// every record the agents keep and can take a while, and the ones after read
/// only what is new. Empty until it lands, or if it fails.
///
/// `readsAgentRecords` is false while This Mac counts only the Claude Code and
/// Codex sessions Carbon ran; an older server sends nothing, and always read them.
export function useTokenActivity(inScope: (cwd: string) => boolean): {
  hours: [number, number][];
  readsAgentRecords: boolean;
} {
  const [activity, setActivity] = useState<TokenActivity | null>(null);
  const version = useAgentRecordsVersion();
  useEffect(() => {
    let active = true;
    invoke<TokenActivity>("token_activity", {}, LOCAL).then(
      (next) => { if (active) setActivity(next); },
      (error) => console.error("token activity failed", error),
    );
    return () => { active = false; };
  }, [version]);
  const hours = useMemo(
    () => (activity?.byCwd ?? []).filter((row) => inScope(row.cwd)).flatMap((row) => row.hours),
    [activity, inScope],
  );
  return { hours, readsAgentRecords: activity?.readsAgentRecords !== false };
}
