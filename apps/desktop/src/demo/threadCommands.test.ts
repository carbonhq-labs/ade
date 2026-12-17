import { expect, it } from "vitest";
import { filterCommands } from "@/components/workspace/threadCommands";

const commands = [
  { group: "Atoms", label: "Buildie" },
  { group: "This thread", label: "Pin thread" },
  { group: "Threads", label: "Set up Carbon", keywords: "ade worktrees" },
  { group: "Files", label: "README.md", keywords: "Carbon" },
  { group: "Files", label: "carbon.json", keywords: "ade" },
  { group: "Actions", label: "New thread" },
] as const;

it("keeps groups in menu order and ranks filenames above matches in the project name", () => {
  expect(filterCommands([...commands], "All", "")).toEqual(commands);
  expect(filterCommands([...commands], "All", "CARBON")).toEqual([commands[2], commands[4], commands[3]]);
});

it("includes contextual actions in Actions without leaking them into Threads", () => {
  expect(filterCommands([...commands], "Actions", "thread")).toEqual([commands[1], commands[5]]);
  expect(filterCommands([...commands], "Threads", "worktrees  ADE")).toEqual([commands[2]]);
  expect(filterCommands([...commands], "Threads", "pin")).toEqual([]);
});
