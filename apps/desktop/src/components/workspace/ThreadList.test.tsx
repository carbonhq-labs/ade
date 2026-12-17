// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { SessionIndexItem } from "@/types/events";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ThreadList } from "./ThreadList";

vi.mock("./SessionCard", () => ({ OwnerAvatar: () => null }));
vi.mock("./ThreadActivity", () => ({ ThreadActivity: () => null }));

const threads = ["Release", "Review", "Build"].map((title, index) => ({
  sessionId: String(index), title, modified: new Date().toISOString(),
})) as SessionIndexItem[];
const select = vi.fn();
const host = document.createElement("div");
let root: ReturnType<typeof createRoot>;
function render(detail?: ReactNode) {
  act(() => root.render(<TooltipProvider>
    <ThreadList threads={threads} projects={[]} start={vi.fn()} detail={detail}
      select={select} busy={item => item.title === "Build"}
      searchText={item => item.title === "Review" ? "#42 Polish sidebar" : ""}
      actions={() => null} preview={() => null} meta={item => "Branch " + item.sessionId} />
  </TooltipProvider>));
}
function click(selector: string) {
  act(() => host.querySelector<HTMLElement>(selector)!.click());
}
afterEach(() => {
  act(() => root.unmount());
  select.mockClear();
});

it("opens the matching child by pull number and preserves search and density on return", () => {
  root = createRoot(host);
  render();
  click('[aria-label="Search threads"]');
  const input = host.querySelector("input")!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "#42");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(host.querySelectorAll(".managed-row")).toHaveLength(1);
  expect(host.textContent).toContain("Branch 1");
  click('[aria-label="Compact rows"]');
  click(".managed-row button");
  expect(select).toHaveBeenCalledWith(threads[1]);
  render(<div>Conversation</div>);
  expect(host.textContent).toBe("Conversation");
  render();
  expect(host.querySelector("input")?.value).toBe("#42");
  expect(host.textContent).toContain("Review");
  expect(host.textContent).not.toContain("Branch");
});

it("limits rows to the selected status and allows collapsing the group", () => {
  root = createRoot(host);
  render();
  click("button[aria-pressed]:nth-child(2)");
  expect(host.querySelectorAll(".managed-row")).toHaveLength(1);
  expect(host.textContent).toContain("Build");
  click("section > button[aria-expanded=true]");
  expect(host.querySelector(".managed-row")).toBeNull();
  click("section > button[aria-expanded=false]");
  expect(host.querySelector(".managed-title")?.textContent).toBe("Build");
});
