// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { PullRequest } from "@/types/events";
import { invoke } from "@/lib/transport";
import { TooltipProvider } from "../ui/tooltip";
import { PullDiff, parseFiles } from "./PullDiff";
import { PullComment, usePullOptions, PullFields } from "./PullControls";

vi.mock("@/lib/transport", () => ({ invoke: vi.fn() }));
vi.mock("@/hooks/useHighlighter", () => ({ useHighlighter: () => false }));
vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
const mock = vi.mocked(invoke);
const url = "https://github.com/example/carbon/pull/42";
const props = { cwd: "/carbon", pr: { url, number: 42, state: "OPEN", comments: [] } as unknown as PullRequest, refresh: vi.fn() };
const container = document.createElement("div");
document.body.appendChild(container);
let root: ReturnType<typeof createRoot>;
afterEach(() => {
  act(() => root.unmount());
  vi.resetAllMocks();
});

it("keeps failed GitHub comments and posts the draft only on explicit submission", async () => {
  root = createRoot(container);
  act(() => root.render(<TooltipProvider><PullComment {...props}/></TooltipProvider>));
  const input = container.querySelector("textarea")!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input, "Please review");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(mock).not.toHaveBeenCalled();
  mock.mockRejectedValueOnce(new Error("Offline"));
  await act(async () => container.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
  expect(mock).toHaveBeenCalledWith("edit_pr", { cwd: "/carbon", number: 42, url, edit: { change: "comment", value: "Please review" } });
  expect(input.value).toBe("Please review");
  expect(container.textContent).toContain("Offline");
  expect(props.refresh).not.toHaveBeenCalled();
  mock.mockResolvedValueOnce(undefined);
  await act(async () => container.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
  expect(props.refresh).toHaveBeenCalledOnce();
  expect(input.value).toBe("");
});

it("avoids edits on a repository mismatch and displays raw patch text safely", async () => {
  root = createRoot(container);
  mock.mockResolvedValueOnce({ pullRequest: { url: "https://github.com/other/carbon/pull/42" } });
  function Fields() {
    return <PullFields {...props} options={usePullOptions(props)}/>;
  }
  await act(async () => root.render(<Fields/>));
  expect(container.textContent).toContain("editing unavailable");
  mock.mockResolvedValueOnce("diff --git a/test b/test\n@@ -1 +1 @@\n-old\n+<span>new</span>\n");
  await act(async () => root.render(<TooltipProvider><PullDiff {...props} heading={null} toolbar={() => null} guide={false} displays={new Map()} copy={vi.fn()}/></TooltipProvider>));
  expect(container.textContent).toContain("+<span>new</span>");
  expect(mock.mock.calls.map(c => c[0])).toEqual(["pr_options", "pr_diff"]);
});

it("counts changes across hunks without counting file headers", () => {
  const patch = "diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1 +1 @@\n-old\n+new\n@@ -9 +9,2 @@\n here\n+after\ndiff --git a/b b/b\n@@ -1 +1 @@\n-A\n+B\n";
  const files = parseFiles(patch);
  expect(files.map(f => [f.path, f.added, f.removed])).toEqual([["a",2,1],["b",1,1]]);
  expect(files.map(f => f.raw).join("")).toEqual(patch);
});

it("keeps review progress for the current revision across Guide and Diff", async () => {
  root = createRoot(container);
  const patch = "diff --git a/file.ts b/file.ts\n--- a/file.ts\n+++ b/file.ts\n@@ -1 +1 @@\n-old\n+new\n";
  mock.mockImplementation(async () => patch);
  const displays = new Map();
  const show = (guide: boolean, updatedAt: string) => act(async () => root.render(
    <TooltipProvider>
      <PullDiff {...props} pr={{...props.pr, updatedAt}} guide={guide} displays={displays} heading={null} toolbar={tools => tools} copy={vi.fn()}/>
    </TooltipProvider>
  ));
  const reviewed = () => container.querySelector<HTMLInputElement>('[aria-label="Reviewed file.ts"]')!;
  await show(true, "first");
  expect(container.querySelector(".change-lines")?.textContent).toBe("-old+new");
  act(() => reviewed().click());
  expect(container.querySelector(".change-section pre")).toBeNull();
  await show(false, "first");
  expect(reviewed().checked).toBe(true);
  act(() => container.querySelector<HTMLButtonElement>('[aria-label="Expand all"]')!.click());
  expect(container.querySelector(".change-section pre")?.textContent).toContain("+new");
  await show(false, "next");
  expect(reviewed().checked).toBe(false);
});
