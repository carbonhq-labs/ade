type Entry = { name: string; command: string; timeout: number };
export type Repo = {
  repo: string;
  branch: string;
  lazy: boolean;
  scripts: { initialize: string; refresh: string };
  timeouts: { initialize: number; refresh: number };
  startup: (Entry & { port?: number })[];
  commands: Entry[];
  fromFile?: boolean;
  sha?: string;
};

export type Build = {
  id: string;
  version: number;
  mode: string;
  state: "building" | "verified" | "active" | "failed" | "stale";
  size: string;
  harness: string;
  at: number;
  logs: string[];
};

export type Setup = {
  version: number;
  repositories: Repo[];
  history: { version: number; at: number; source: string }[];
  snapshots: boolean;
  builds: Build[];
};
