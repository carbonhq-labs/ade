import { useEffect, useMemo, useState } from "react";
import { useLocalStorage } from "@/hooks/useLocalStorage";
import { organization, organizationChanged, THREAD_FOLDERS_KEY } from "@/lib/taskOptions";
import type { ThreadGrouping } from "@/lib/sessionGroups";
import type { SessionIndexItem, SessionStatus } from "@/types/events";

type GroupBy = ThreadGrouping["groupBy"];
export type Density = "Detailed" | "Compact";
export const threadFilters = ["All", "Unread", "Working", "Waiting for you", "Pinned"] as const;
export type ThreadFilter = (typeof threadFilters)[number];

export function matchesThread(filter: ThreadFilter, item: Pick<SessionIndexItem, "pinned">, status: SessionStatus, asking: boolean) {
  switch (filter) {
    case "Unread": return status === "completed";
    case "Working": return status === "in_progress" && !asking;
    case "Waiting for you": return asking;
    case "Pinned": return item.pinned;
    default: return true;
  }
}

export function useThreadView(initial: GroupBy = "None", key = "carbon.threads") {
  const [groupBy, setGroupBy] = useLocalStorage<GroupBy>(key + ".groupBy", initial);
  const [density, setDensity] = useLocalStorage<Density>(key + ".density", "Detailed");
  const [filter, setFilter] = useState<ThreadFilter>("All");
  const [created, setCreated] = useLocalStorage<string[]>(THREAD_FOLDERS_KEY, []);
  const [labels, setLabels] = useState(organization);
  useEffect(() => organizationChanged.subscribe(() => setLabels(organization())), []);
  const folders = useMemo(() => [...new Set([...created, ...Object.values(labels).flatMap(l => l.folders)])], [created, labels]);
  const grouping = useMemo(() => ({ groupBy, labels, folders }), [groupBy, labels, folders]);
  return {
    grouping, setGroupBy, density, setDensity, filter, setFilter,
    createFolder: (name: string) => {
      setCreated(list => list.includes(name) ? list : [...list, name]);
      setGroupBy("Folders");
    },
  };
}

export type ThreadView = ReturnType<typeof useThreadView>;
