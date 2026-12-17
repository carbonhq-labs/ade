import { useState } from "react";
import { organize, type TaskOptions } from "@/lib/taskOptions";
import type { Draft } from "./useDrafts";

export function useComposerTask({ draft, update }: {
  draft?: Draft; update: (id: string, value: Partial<Draft>) => void;
}) {
  const [fresh, setFresh] = useState<TaskOptions>({});
  const options = draft?.taskOptions ?? fresh;
  function change(patch: Partial<TaskOptions>) {
    const next = { ...options, ...patch };
    if (draft) update(draft.id, { taskOptions: next });
    else setFresh(next);
  }
  function sentLocal(sessionId: string) {
    organize(sessionId, options);
    if (!draft) setFresh(current => current === options ? {} : current);
  }
  return { options, change, sentLocal, reset: () => setFresh({}) };
}
