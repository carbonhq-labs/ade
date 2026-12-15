// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import * as cloud from "@/lib/workspaceCloud";
import { PreviousChats } from "./MachinePreviews";

const scope = { workspace: "studio", id: "task" };
const list = "Previous Cloud conversations";
const older = "Load older messages";
const sessions = [{ session: "a", created: 200 }, { session: "b", created: 100 }];
const label = (index: number) => `Before ${new Date(sessions[index].created * 1000).toLocaleString()}`;
const page = (text: string, olderBefore: number | null) => ({ messages: [{ role: "assistant", text }], olderBefore });
const button = (name: string) => [...document.querySelectorAll("button")].find(b => b.textContent === name);
const click = (name: string) => act(async () => button(name)!.click());

let root: ReturnType<typeof createRoot>;
async function open() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  const request = vi.spyOn(cloud, "request").mockResolvedValueOnce({ sessions });
  await act(async () => root.render(<PreviousChats {...scope} />));
  await click(list);
  return request;
}

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("prepends older messages, retaining the same page and cursor for retry", async () => {
  const request = await open();
  request.mockResolvedValueOnce(page("Newest", 920)).mockRejectedValueOnce(Error("Try again"))
    .mockResolvedValueOnce({ messages: [], olderBefore: 134 }).mockResolvedValueOnce(page("Oldest", null));
  await click(label(0));
  await click(older);
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("Try again");
  expect(document.body.textContent).toContain("Newest");
  await click(older);
  await click(older);
  expect(request.mock.calls.slice(2)).toEqual([920, 920, 134].map(before =>
    ["handoffHistory", { ...scope, session: "a", before }]));
  expect([...document.querySelectorAll("p")].map(p => p.textContent)).toEqual(["assistant Oldest", "assistant Newest"]);
  expect(button(older)).toBeUndefined();
});

it("ignores a late page after switching conversations and clears history when the machine changes", async () => {
  const request = await open();
  let finish!: (result: unknown) => void;
  const pending = new Promise(resolve => { finish = resolve; });
  request.mockResolvedValueOnce(page("First", 920)).mockReturnValueOnce(pending).mockResolvedValueOnce(page("Second", null));
  await click(label(0));
  await click(older);
  expect(button("Loading older messages…")?.disabled).toBe(true);
  await click(label(1));
  await act(async () => finish(page("Stale", 134)));
  expect(document.body.textContent).toContain("Second");
  expect(document.body.textContent).not.toMatch(/First|Stale/);
  expect(button(older)).toBeUndefined();
  await act(async () => root.render(<PreviousChats {...scope} id="other" />));
  expect(document.body.textContent).toBe(list);
});
