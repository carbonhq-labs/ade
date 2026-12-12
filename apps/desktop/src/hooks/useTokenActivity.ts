import { useEffect, useMemo, useState } from "react";

import { invoke, LOCAL } from "@/lib/transport";
import type { TokenActivity } from "@/types/TokenActivity";

/// What every agent on this Mac spent, by hour, narrowed to the working
/// directories `inScope` keeps. Read once per mount: the first read after an
/// install counts every record the agents keep and can take a while, and the
/// ones after read only what is new. Empty until it lands, or if it fails.
export function useTokenActivity(inScope: (cwd: string) => boolean): [number, number][] {
  const [activity, setActivity] = useState<TokenActivity | null>(null);
  useEffect(() => {
    let active = true;
    invoke<TokenActivity>("token_activity", {}, LOCAL).then(
      (next) => { if (active) setActivity(next); },
      (error) => console.error("token activity failed", error),
    );
    return () => { active = false; };
  }, []);
  return useMemo(
    () => (activity?.byCwd ?? []).filter((row) => inScope(row.cwd)).flatMap((row) => row.hours),
    [activity, inScope],
  );
}
