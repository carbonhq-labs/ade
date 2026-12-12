// @vitest-environment happy-dom
import { IS_MAC } from "@/lib/platform";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { siGithub, siLinear } from "simple-icons";

import { resetKnownFavicons } from "@/lib/browser";
import type { BoardPost } from "@/lib/board/types";
import { installNewTabIntent, wantsNewTab } from "@/lib/newTabIntent";
import { invoke } from "@/lib/transport";

import { BoardPostRow, type BoardLink } from "./BoardPostRow";

vi.mock("@/components/atoms/AtomAvatar", () => ({ default: () => null }));
vi.mock("@/lib/transport", async (original) => ({
  ...await original<typeof import("@/lib/transport")>(),
  invoke: vi.fn(async () => []),
  listen: vi.fn(async () => () => {}),
  fileSrc: (path: string) => `asset://localhost${path}`,
}));

const TEXT = [
  "PR: [the fix](https://github.com/matthieu-pm/carbonhq/pull/1).",
  "Spec on https://linear.app/carbon/issue/CBN-1 and docs at https://example.com/guide?x=1&y=2.",
  "Bare host carbonhq.dev/docs too.",
  "[evil](javascript:alert(1)) <a href=\"javascript:alert(2)\">raw</a> <img src=x onerror=alert(3)>",
  "[<b>bold</b> & co](https://example.org/a)",
].join("\n\n");

const post = (text: string, links: BoardPost["links"] = []): BoardPost => ({
  id: "p1", channel: "atoms/buildie", text, labels: {}, createdAt: "2026-12-09T17:00:00Z",
  author: { kind: "person", id: "u", name: "Matthieu", handle: "matthieu" } as BoardPost["author"],
  replyCount: 0, replyAuthors: [], unread: false, reactions: [], links,
});

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let stopIntent: () => void;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  stopIntent = installNewTabIntent();
  resetKnownFavicons();
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  stopIntent();
  vi.unstubAllGlobals();
});

async function render(onLink: (link: BoardLink) => void, text = TEXT, links: BoardPost["links"] = []) {
  await act(async () => root.render(<BoardPostRow post={post(text, links)} onLink={onLink} />));
  // Streamdown parses after its first commit.
  await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
  return [...host.querySelectorAll<HTMLAnchorElement>("a.board-link")];
}

const markOf = (a: Element) => a.querySelector(".board-link-mark");

it("links Markdown links, scheme URLs and bare hosts alike", async () => {
  const anchors = await render(() => {});
  expect(anchors.map((a) => a.getAttribute("href"))).toEqual([
    "https://github.com/matthieu-pm/carbonhq/pull/1",
    "https://linear.app/carbon/issue/CBN-1",
    "https://example.com/guide?x=1&y=2",
    "https://carbonhq.dev/docs",
    "https://example.org/a",
  ]);
  for (const a of anchors) expect(a.hasAttribute("data-opens-tab")).toBe(true);
});

it("draws a service's mark, a site's favicon, and a link glyph where the favicon fails", async () => {
  const anchors = await render(() => {});
  expect(markOf(anchors[0])?.querySelector("path")?.getAttribute("d")).toBe(siGithub.path);
  expect(markOf(anchors[1])?.querySelector("path")?.getAttribute("d")).toBe(siLinear.path);
  const favicon = markOf(anchors[2]) as HTMLImageElement;
  expect(favicon.tagName).toBe("IMG");
  expect(favicon.getAttribute("src")).toBe("https://example.com/favicon.ico");
  await act(async () => { favicon.dispatchEvent(new Event("error")); });
  expect(markOf(anchors[2])?.getAttribute("data-mark")).toBe("generic");
});

it("never makes a javascript: link clickable, and escapes what the text holds", async () => {
  await render(() => {});
  expect(host.querySelector("a[href^='javascript' i]")).toBeNull();
  expect(host.querySelector("script, [onerror], [onclick]")).toBeNull();
  expect(host.textContent).toContain("evil");
  // Markdown's sanitizer keeps harmless inline HTML; the ampersand stays text.
  expect(host.querySelector("a[href='https://example.org/a']")?.textContent).toBe("bold & co");
});

it("hands a plain click to the Board as a lit open, and an accelerator click as a new-tab one", async () => {
  const seen: { link: BoardLink; newTab: boolean }[] = [];
  const anchors = await render((link) => seen.push({ link, newTab: wantsNewTab() }));
  act(() => { anchors[0].dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })); });
  act(() => { anchors[2].dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, metaKey: IS_MAC, ctrlKey: !IS_MAC })); });
  expect(seen).toEqual([
    { link: { kind: "url", label: "https://github.com/matthieu-pm/carbonhq/pull/1", target: "https://github.com/matthieu-pm/carbonhq/pull/1" }, newTab: false },
    { link: { kind: "url", label: "https://example.com/guide?x=1&y=2", target: "https://example.com/guide?x=1&y=2" }, newTab: true },
  ]);
});

it("draws web chips as links behind their mark, and leaves an unsupported one inert", async () => {
  const onLink = vi.fn();
  await render(onLink, "No links in the text.", [
    { kind: "url", label: "Linear issue", target: "https://linear.app/carbon/issue/CBN-2" },
    { kind: "pr", label: "PR #7", target: "https://github.com/matthieu-pm/carbonhq/pull/7" },
    { kind: "url", label: "Script", target: "javascript:alert(1)" },
    { kind: "url", label: "Local file", target: "file:///etc/passwd" },
    { kind: "run", label: "Open run", target: "run-1" },
  ]);
  const chips = [...host.querySelectorAll<HTMLElement>(".board-chip")];
  expect(chips.map((chip) => chip.tagName)).toEqual(["A", "A", "SPAN", "SPAN", "BUTTON"]);
  expect(chips[0].className).toContain("board-chip-link");
  expect(chips[0].querySelector("path")?.getAttribute("d")).toBe(siLinear.path);
  expect(chips[1].querySelector("path")?.getAttribute("d")).toBe(siGithub.path);
  for (const inert of chips.slice(2, 4)) {
    expect(inert.hasAttribute("href")).toBe(false);
    expect(inert.hasAttribute("data-opens-tab")).toBe(false);
    act(() => { inert.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })); });
  }
  expect(onLink).not.toHaveBeenCalled();
  act(() => { chips[1].dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })); });
  expect(onLink).toHaveBeenCalledWith({ kind: "pr", label: "PR #7", target: "https://github.com/matthieu-pm/carbonhq/pull/7" });
});

it("prefers the icon a site declared in Carbon's browser, then /favicon.ico, then the glyph", async () => {
  // The site declares its icon at a path of its own and serves no /favicon.ico.
  resetKnownFavicons([{ url: "https://alt.example/docs/intro", favicon: "https://alt.example/static/brand-icon.png" }]);
  const [anchor] = await render(() => {}, "See https://alt.example/guide for it.");
  const declared = markOf(anchor) as HTMLImageElement;
  expect(declared.getAttribute("src")).toBe("https://alt.example/static/brand-icon.png");
  await act(async () => { declared.dispatchEvent(new Event("error")); });
  const root = markOf(anchor) as HTMLImageElement;
  expect(root.getAttribute("src")).toBe("https://alt.example/favicon.ico");
  await act(async () => { root.dispatchEvent(new Event("error")); });
  expect(markOf(anchor)?.getAttribute("data-mark")).toBe("generic");
});

it("learns declared icons from the Board Browser's history", async () => {
  vi.mocked(invoke).mockImplementation(async (command: string, args?: unknown) =>
    command === "browser_history" && (args as { sessionId: string }).sessionId === "board-workspace"
      ? [{ url: "https://alt.example/b", title: "", favicon: "https://alt.example/assets/newest.svg", visits: 1, last: 2 },
        { url: "https://alt.example/a", title: "", favicon: "https://alt.example/assets/older.svg", visits: 1, last: 1 }]
      : []);
  const [anchor] = await render(() => {}, "https://alt.example/c");
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  expect(markOf(anchor)?.getAttribute("src")).toBe("https://alt.example/assets/newest.svg");
});

it("keeps a live tab's icon when a slower Board history read lands with an older one", async () => {
  let loadHistory!: (visits: unknown[]) => void;
  vi.mocked(invoke).mockImplementation(async (command: string) => command === "browser_history"
    ? new Promise((resolve) => { loadHistory = resolve; })
    : []);
  resetKnownFavicons([{ url: "https://fresh.example/current", favicon: "https://fresh.example/fresh.svg" }]);
  const [fresh, other] = await render(() => {}, "https://fresh.example/docs and https://history.example/a");
  expect(markOf(fresh)?.getAttribute("src")).toBe("https://fresh.example/fresh.svg");
  expect(markOf(other)?.getAttribute("src")).toBe("https://history.example/favicon.ico");
  await act(async () => loadHistory([
    { url: "https://history.example/new", title: "", favicon: "https://history.example/new.svg", visits: 1, last: 3 },
    { url: "https://fresh.example/previous", title: "", favicon: "https://fresh.example/old.svg", visits: 1, last: 2 },
    { url: "https://history.example/old", title: "", favicon: "https://history.example/old.svg", visits: 1, last: 1 },
  ]));
  // History fills only the origin no tab speaks for, with its newest visit.
  expect(markOf(fresh)?.getAttribute("src")).toBe("https://fresh.example/fresh.svg");
  expect(markOf(other)?.getAttribute("src")).toBe("https://history.example/new.svg");
});

it("draws a Carbon mention as a chip beside ordinary links, with the post's files under them", async () => {
  const seen: BoardLink[] = [];
  const text = "Plan in [Board demo plan](carbon://page/01PAGE), spec at https://example.com/spec.";
  const withFiles: BoardPost = {
    ...post(text),
    attachments: [
      { id: "f1", name: "shot.png", type: "image/png", size: 1747, path: "/tmp/shot.png" },
      { id: "f2", name: "notes.zip", type: "application/zip", size: 2048, path: "/tmp/notes.zip" },
    ],
  };
  await act(async () => root.render(<BoardPostRow post={withFiles} onLink={(link) => seen.push(link)} />));
  await act(async () => { await new Promise((r) => setTimeout(r, 50)); });

  const chip = host.querySelector<HTMLButtonElement>(".board-ref-chip");
  expect(chip?.dataset.kind).toBe("page");
  expect(chip?.textContent).toContain("Board demo plan");
  expect([...host.querySelectorAll("a.board-link")].map((a) => a.getAttribute("href"))).toEqual(["https://example.com/spec"]);
  await act(async () => chip!.click());
  expect(seen).toEqual([{ kind: "ref", label: "01PAGE", target: "carbon://page/01PAGE" }]);

  expect(host.querySelector(".board-files img")).not.toBeNull();
  expect(host.querySelector(".board-files")?.textContent).toContain("notes.zip");
});
