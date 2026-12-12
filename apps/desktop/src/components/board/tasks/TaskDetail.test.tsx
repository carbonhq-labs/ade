// @vitest-environment happy-dom
import { IS_MAC } from "@/lib/platform";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { siGithub } from "simple-icons";

import { TooltipProvider } from "@/components/ui/tooltip";
import type { BoardPost, BoardTask } from "@/lib/board/types";
import { installNewTabIntent, wantsNewTab } from "@/lib/newTabIntent";

import type { BoardLink } from "../BoardPostRow";
import TaskDetail, { taskDescription } from "./TaskDetail";

vi.mock("@/components/atoms/AtomAvatar", () => ({ default: () => null }));
vi.mock("@/lib/transport", async (original) => ({
  ...await original<typeof import("@/lib/transport")>(),
  invoke: vi.fn(async () => []),
  listen: vi.fn(async () => () => {}),
}));

const author = { kind: "person", id: "u", name: "Matthieu", handle: "matthieu" } as BoardTask["createdBy"];

/// A task made from a Board message whose body carries a Markdown link and a
/// bare URL, finished with a result that links its PR.
const TASK: BoardTask = {
  id: "41", channel: "atoms/buildie", state: "done", labels: {}, blocks: [], blockedBy: [],
  title: "Bump the SDK",
  text: "Bump the SDK\n\nNotes in [the changelog](https://example.com/changelog) and https://www.wikipedia.org/wiki/SDK.\n\n[bad](javascript:alert(1))",
  result: "Done in https://github.com/matthieu-pm/carbonhq/pull/8",
  createdBy: author, createdAt: "2026-12-09T17:00:00Z",
};

const HISTORY: BoardPost[] = [{
  id: "42", channel: "atoms/buildie", text: "Claimed; see react.dev/learn", labels: {}, author,
  createdAt: "2026-12-09T17:01:00Z", replyCount: 0, replyAuthors: [], unread: false, reactions: [], links: [],
}];

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let stopIntent: () => void;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  stopIntent = installNewTabIntent();
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  stopIntent();
  vi.unstubAllGlobals();
});

async function render(onOpenLink: (link: BoardLink) => void, task = TASK, history = HISTORY) {
  await act(async () => root.render(<TooltipProvider>
    <TaskDetail task={task} tasks={new Map()} looks={new Map()} now={Date.parse("2026-12-09T18:00:00Z")}
      history={history} onClose={() => {}} onSelectTask={() => {}} onAction={async () => {}} onOpenLink={onOpenLink} />
  </TooltipProvider>));
  await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
  return [...host.querySelectorAll<HTMLAnchorElement>("a.board-link")];
}

it("links the description, the result and the history as a channel does", async () => {
  const anchors = await render(() => {});
  expect(anchors.map((a) => a.getAttribute("href"))).toEqual([
    "https://example.com/changelog",
    "https://www.wikipedia.org/wiki/SDK",
    "https://github.com/matthieu-pm/carbonhq/pull/8",
    "https://react.dev/learn",
  ]);
  for (const a of anchors) expect(a.hasAttribute("data-opens-tab")).toBe(true);
  expect(anchors[2].querySelector("path")?.getAttribute("d")).toBe(siGithub.path);
  expect(host.querySelector("a[href^='javascript' i]")).toBeNull();
  expect(host.textContent).toContain("bad");
});

it("routes a plain click lit and a an accelerator click to a new tab", async () => {
  const seen: { target: string; newTab: boolean }[] = [];
  const anchors = await render((link) => seen.push({ target: link.target, newTab: wantsNewTab() }));
  act(() => { anchors[0].dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })); });
  act(() => { anchors[1].dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, metaKey: IS_MAC, ctrlKey: !IS_MAC })); });
  expect(seen).toEqual([
    { target: "https://example.com/changelog", newTab: false },
    { target: "https://www.wikipedia.org/wiki/SDK", newTab: true },
  ]);
});

it("keeps a link on the title line in the description, since the heading is plain", async () => {
  const task = { ...TASK, title: "Read https://example.com/spec first", text: "Read https://example.com/spec first\nthen bump", result: undefined };
  const anchors = await render(() => {}, task);
  expect(host.querySelector("h2")?.querySelector("a")).toBeNull();
  expect(anchors[0].getAttribute("href")).toBe("https://example.com/spec");
});

it("shows no description for a task that is its title alone, unless the title links", () => {
  expect(taskDescription({ title: "Bump the SDK", text: "Bump the SDK" })).toBeNull();
  expect(taskDescription({ title: "Bump the SDK", text: "Bump the SDK\nsoon" })).toBe("soon");
  expect(taskDescription({ title: "See [docs](https://x.dev/a)", text: "See [docs](https://x.dev/a)" })).toBe("See [docs](https://x.dev/a)");
  expect(taskDescription({ title: "Open carbonhq.dev/docs", text: "Open carbonhq.dev/docs" })).toBe("Open carbonhq.dev/docs");
});

it("leaves a list inside a history message its list layout", async () => {
  const style = document.createElement("style");
  // Vitest blanks CSS imports, `?raw` included, so the sheet is read off disk.
  style.textContent = readFileSync(resolve(__dirname, "tasks.css"), "utf8");
  document.head.append(style);
  try {
    await render(() => {}, TASK, [{ ...HISTORY[0], text: "Steps:\n\n1. Claim\n2. Ship\n\n- a bullet" }]);
    const row = host.querySelector<HTMLLIElement>(".board-task-history > li")!;
    const inner = [...row.querySelectorAll<HTMLLIElement>("ol > li, ul > li")];
    expect(inner.map((li) => li.textContent)).toEqual(["Claim", "Ship", "a bullet"]);
    expect(getComputedStyle(row).display).toBe("grid");
    for (const li of inner) expect(getComputedStyle(li).display).not.toBe("grid");
  } finally {
    style.remove();
  }
});
