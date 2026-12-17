// @vitest-environment happy-dom
import { expect, it } from "vitest";
import { cloudBranches, organize, organization, sharedLabels, sizeAllowed, transcriptMessages } from "./taskOptions";
import type { AgentEvent } from "@/types/events";
import type { Workspace } from "./workspaceCloud";

it("keeps local-only branches out of Cloud without mutating checkout choices", () => {
  const local = { current: "draft", dirty: 3, branches: ["draft"], defaultBase: "origin/main",
    worktreeBases: ["draft", "origin/feature/ui", "origin/main"] };
  expect(cloudBranches(local)).toEqual({ current: null, dirty: 0, branches: ["feature/ui", "main"],
    worktreeBases: ["feature/ui", "main"], defaultBase: "main" });
  expect(local.current).toBe("draft");
  expect(cloudBranches({ ...local, worktreeBases: ["draft"] })).toBeNull();
});

it("respects plan gates and never enables a machine without capacity", () => {
  const pro = { id: "xlarge", cpu: 8, ram: 32, weight: 12, plan: "pro" };
  expect(sizeAllowed({ plan: "plus" } as Workspace, pro)).toBe(false);
  expect(sizeAllowed({ plan: "pro" } as Workspace, pro)).toBe(true);
  expect(sizeAllowed({ plan: "max" } as Workspace, { ...pro, available: false })).toBe(false);
});

it("keeps personal folders and pins off the shared task", () => {
  const options = { folders: ["My work"], sharedFolders: ["Review"], tags: ["Design"], pinned: true };
  organize("task", options);
  expect(organization().task).toEqual({ folders: ["My work", "Review"], tags: ["Design"], pinned: true });
  expect(sharedLabels(options)).toEqual({ folders: ["Review"], tags: ["Design"] });
});

it("shares committed text, tool calls and outputs without private thoughts, attachments or live deltas", () => {
  const events = [
    { type: "user_message", text: "Check it", images: [{ path: "private" }] },
    { type: "reasoning", text: "private" },
    { type: "delta", text: "partial" },
    { type: "tool_call_started", name: "Read", input: { file: "code" } },
    { type: "tool_call_completed", result: { text: "OK", data: "private" } },
    { type: "assistant_text", text: "Done" },
  ].map(payload => ({ payload })) as AgentEvent[];
  expect(transcriptMessages(events)).toEqual([
    { role: "user", text: "Check it" }, { role: "tool", text: 'Read {"file":"code"}' },
    { role: "output", text: "OK" }, { role: "assistant", text: "Done" },
  ]);
});

it("can remove the last folder and tag from a thread", () => {
  organize("thread", { folders: ["Inbox"], tags: ["UI"] });
  organize("thread", { folders: [], tags: [] });
  expect(organization().thread).toMatchObject({ folders: [], tags: [] });
});
