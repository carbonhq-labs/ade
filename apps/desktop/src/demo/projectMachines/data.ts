import { Laptop, Monitor, Server } from "lucide-react";
import type { ProjectMark } from "@/lib/sessionGroups";
import type { Project, SessionIndexItem } from "@/types/events";

export type StudioControls = {
  studio: "asleep" | "waking" | "online";
  wake: () => void;
};

export const machines = {
  "This Mac": Laptop,
  Devbox: Server,
  Studio: Monitor,
  Build: Server,
};

export type Machine = keyof typeof machines;
export type Location = { machine: Machine; path: string };
export type DemoProject = Project & { locations: Location[] };
export type Destination = { project: string; location: Location };
export type Chat = Destination & {
  id: string;
  messages: string[];
  modified: string;
  parent?: string;
  activity?: ProjectMark;
  settled?: boolean;
};

export function project(name: string, locations: Location[], color = "gray", folders: string[] = []): DemoProject {
  return {
    name, locations, color, path: locations[0].path, folders, icon: "folder",
    pinned: false, space: null, lastSelected: "", remote: null,
  };
}

export const projects = [
  project("Carbon", [
    { machine: "This Mac", path: "~/Code/carbonhq" },
    { machine: "Devbox", path: "/srv/repos/carbonhq" },
    { machine: "Studio", path: "~/Projects/carbonhq" },
  ], "blue", ["~/Code/t3code-clone", "~/Code/bot-avatars"]),
  project("Forge", [
    { machine: "This Mac", path: "~/Code/forge" },
    { machine: "Devbox", path: "/srv/repos/forge" },
  ], "purple"),
  project("Mimo", [{ machine: "This Mac", path: "~/Code/mimo" }], "green"),
  project("Portfolio", [{ machine: "This Mac", path: "~/Code/portfolio" }]),
];

function sample(index: number, machine: Machine, title: string, minutes: number): Chat {
  const item = projects[index];
  return {
    id: title, project: item.name, location: item.locations.find((l) => l.machine === machine)!,
    messages: [title], modified: new Date(Date.now() - minutes * 60_000).toISOString(),
  };
}

const login = sample(0, "Devbox", "Fix login redirect", 2);

export const chats: Chat[] = [
  { ...login, activity: "working" },
  { ...sample(0, "Devbox", "Trace auth", 3), parent: login.id, activity: "working" },
  { ...sample(0, "Devbox", "Test sign-in", 4), parent: login.id, activity: "working" },
  { ...sample(0, "Devbox", "Check URLs", 5), parent: login.id, activity: "asking" },
  { ...sample(0, "This Mac", "Review sidebar", 8), activity: "working" },
  { ...sample(0, "This Mac", "Add shortcuts", 21), activity: "completed" },
  { ...sample(1, "This Mac", "Improve call history", 45), activity: "working" },
  sample(0, "Devbox", "Run integration tests", 60),
  sample(0, "Studio", "Check release build", 180),
  sample(1, "Devbox", "Test reconnect flow", 240),
  sample(0, "This Mac", "Update changelog", 300),
  { ...sample(0, "Devbox", "Verify sidebar shortcuts", 380), settled: true },
  { ...sample(0, "This Mac", "Update dependencies", 540), settled: true },
];

export function lastUsed(item: DemoProject, recent: Chat[]): Destination {
  const previous = recent.find((chat) => chat.project === item.name);
  const location = item.locations.find((l) => l.machine === previous?.location.machine);
  return { project: item.name, location: location ?? item.locations[0] };
}

export function sessionItem(chat: Chat): SessionIndexItem {
  return {
    sessionId: chat.id, title: chat.messages[0], titleLocked: false,
    cwd: chat.location.path, projectPath: chat.location.path,
    created: chat.modified, modified: chat.modified, archived: !!chat.settled,
    harness: "claude_code", model: "Fable 5.2", effort: "medium", permissionMode: "auto",
    status: chat.activity === "working" ? "in_progress" : chat.activity === "completed" ? "completed" : "idle",
    branch: "main", worktreeName: null, worktreeRemoved: false,
    parentSessionId: chat.parent ?? null, forkFrom: null, threadId: null, issues: [],
    fast: false, pinned: false, hidden: false, aside: false, continueOff: false,
  };
}

export function destinationKey({ project, location }: Destination) {
  return JSON.stringify([project, location.machine]);
}

export function demoMachine(destination: Destination, { studio, wake }: StudioControls) {
  const { location } = destination;
  const sleeping = location.machine === "Studio" && studio !== "online";
  return {
    path: destinationKey(destination), label: location.path,
    name: location.machine, icon: machines[location.machine],
    disabled: sleeping, wake: sleeping ? wake : undefined, waking: studio === "waking",
  };
}

export function demoMachines(project: DemoProject, controls: StudioControls) {
  return project.locations.map((location) => demoMachine({ project: project.name, location }, controls));
}
