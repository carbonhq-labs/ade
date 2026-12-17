// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { PullRequest } from "@/types/events";
import { invoke } from "@/lib/transport";
import { PullComment, PullDiff, PullFields } from "./PullControls";

vi.mock("@/lib/transport", () => ({ invoke: vi.fn() }));
const mock = vi.mocked(invoke);
const url = "https://github.com/example/carbon/pull/42";
const props = { cwd: "/carbon", pr: { url, number: 42, state: "OPEN" } as PullRequest, refresh: vi.fn() };
const container = document.createElement("div");
let root: ReturnType<typeof createRoot>;
afterEach(() => {
  act(() => root.unmount());
  vi.resetAllMocks();
});

it("keeps failed GitHub comments and posts the draft only on explicit submission", async () => {
  root = createRoot(container);
  act(() => root.render(<PullComment {...props}/>));
  const input = container.querySelector("textarea")!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input, "Please review");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(mock).not.toHaveBeenCalled();
  mock.mockRejectedValueOnce(new Error("Offline"));
  await act(async () => container.querySelector("button")!.click());
  expect(mock).toHaveBeenCalledWith("edit_pr", { cwd: "/carbon", number: 42, url, edit: { change: "comment", value: "Please review" } });
  expect(input.value).toBe("Please review");
  expect(container.textContent).toContain("Offline");
  expect(props.refresh).not.toHaveBeenCalled();
  mock.mockResolvedValueOnce(undefined);
  await act(async () => container.querySelector("button")!.click());
  expect(props.refresh).toHaveBeenCalledOnce();
  expect(input.value).toBe("");
});

it("avoids edits on a repository mismatch and displays raw patch text safely", async () => {
  root = createRoot(container);
  mock.mockResolvedValueOnce({ pullRequest: { url: "https://github.com/other/carbon/pull/42" } });
  await act(async () => root.render(<PullFields {...props}/>));
  expect(container.textContent).toContain("editing unavailable");
  mock.mockResolvedValueOnce("diff --git a/test b/test\n@@ -1 +1 @@\n-old\n+<span>new</span>\n");
  await act(async () => root.render(<PullDiff {...props}/>));
  expect(container.textContent).toContain("+<span>new</span>");
  expect(mock.mock.calls.map(c => c[0])).toEqual(["pr_options", "pr_diff"]);
});
