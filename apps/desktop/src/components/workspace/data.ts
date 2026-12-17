import { createContext } from "react";
import type { Atom } from "../atoms/types";
import type { Project, PullRequest, SessionIndexItem as Thread, SessionStatus } from "@/types/events";
import type { BranchMark } from "@/lib/pr";

type Data = {
  items: Thread[];
  atoms: Atom[];
  projects: Project[];
  status: Record<string, SessionStatus>;
  prFor: (path: string, branch: string | null) => BranchMark | undefined;
  pullOwner: string | null;
  pulls: PullRequest[];
  files: string[];
  selected: string | null;
  error: (error: string) => void;
};
export const WorkspaceData = createContext<Data | null>(null);
