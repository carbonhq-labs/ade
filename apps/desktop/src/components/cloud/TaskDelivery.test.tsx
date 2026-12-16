// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { useComposerTask } from "@/hooks/useComposerTask";
import * as cloud from "@/lib/workspaceCloud";
import type { Machine, Overview, Workspace } from "@/lib/workspaceCloud";
import { CloudTaskChat } from "./CloudTaskChat";
import CloudWorkspace from "./Workspace";

vi.hoisted(() => vi.stubEnv("VITE_CARBON_CLOUD_URL", "http://127.0.0.1:4719"));

const scope = { workspace: "studio", id: "task" };
const repo = "team/project";
const head = "a".repeat(40);
const published = {
  repo, base: "main", baseSha: "b".repeat(40), branch: "carbon/task", author: "carbon[bot]", login: "ada",
  state: "open", number: 7, url: `https://github.com/${repo}/pull/7`, head, draft: false, mergeable: true,
  checks: [{ name: "CI", state: "success" }], reviews: [{ author: "bob", state: "COMMENTED", body: "More tests?", comment: 42 }],
  conflict: false, hold: false, auto: false, rounds: 0, activity: [],
};
const button = (label: string) => [...document.querySelectorAll("button")].find(b => b.textContent === label);
const click = async (label: string) => {
  expect(button(label), label).toBeDefined();
  await act(async () => button(label)!.click());
};
async function fill(el: HTMLInputElement | HTMLTextAreaElement, text: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!.call(el, text);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

let root: ReturnType<typeof createRoot>;
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function fixture(openOnly = false) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  const calls: [string, Record<string, unknown>][] = [];
  const view: Record<string, unknown> = { ...published };
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const action = new URL(url).pathname.slice(1);
    if (action === "read") return Response.json({ messages: [{ role: "output", text: "8 tests passed" }], tasks: [], working: true });
    const data = JSON.parse(String(init.body));
    calls.push([action, data]);
    if (action === "deliveryDiff") return Response.json({ ...view, change: { digest: "snapshot", files: ["a.ts"], diff: "+new line", openOnly } });
    if (action === "deliveryHold") Object.assign(view, { hold: data.hold, auto: false });
    if (action === "deliveryPublish") Object.assign(view, published, { draft: data.draft, auto: data.auto });
    if (action === "deliveryMerge") Object.assign(view, { state: "merged" });
    return Response.json(view);
  });
  async function render(machine: Partial<Machine> = {}, catalog: Partial<Overview> = {}, slug = repo) {
    const m = { id: scope.id, project: "p", creator: "me", kind: "task", audience: "private", state: "running", ...machine } as Machine;
    const w = { id: scope.workspace, projects: [{ id: "p", repo: slug }] } as Workspace;
    const overview = { user: { id: "me" }, publishing: true, ...catalog } as Overview;
    await act(async () => root.render(<CloudTaskChat m={m} w={w} overview={overview} close={vi.fn()} />));
  }
  return { render, view, calls };
}

it("keeps a Cloud repository and its chosen base private even when the workspace defaults to shared", async () => {
  fixture();
  const w: Workspace = {
    id: "studio", name: "Studio", plan: "plus", owner: true, billing: false, used: 0, reserved: 0, expires: null,
    defaultSharing: "workspace", mySharing: "inherit", members: [], machines: [], sources: [], invites: [],
    projects: [{ id: "p", repo, creator: "me", audience: "workspace", users: [], branch: "main" }],
  };
  const overview: Overview = {
    user: { id: "me", name: "Ada" }, publishing: true, workspaces: [w], agents: { codex: ["openai"] }, connections: ["openai"],
    sizes: [{ id: "small", cpu: 2, ram: 8, weight: 1 }], plans: [{ id: "plus", name: "Plus", minutes: 100, dollars: 20 }],
    providers: [], local: false, demo: false, versions: {},
  };
  vi.spyOn(cloud, "useCloudAccount").mockReturnValue({ w, overview, plan: overview.plans[0], ready: true, hasSession: true, signup: null });
  vi.spyOn(cloud, "loadOverview").mockResolvedValue(overview);
  const send = vi.spyOn(cloud, "request").mockResolvedValue({ id: "task" });
  let task!: ReturnType<typeof useComposerTask>;
  function Composer() {
    const project = { path: "/app", remote: `github.com/${repo}`, name: "App", space: null, lastSelected: "", folders: [], pinned: false, icon: null, color: null };
    task = useComposerTask({ projects: [project], path: project.path, local: true, branches: null, update: vi.fn(), error: vi.fn() });
    return null;
  }
  await act(async () => root.render(<Composer />));
  await act(async () => task.destination.select(true));
  expect(task.destination.repo).toBe(repo);
  await act(async () => task.change({ branch: "release/v2" }));
  await act(async () => { await task.sendCloud("Check search", "codex", {}); });
  expect(send).toHaveBeenCalledWith("create", expect.objectContaining({ project: "p", branch: "release/v2", audience: "private", users: [] }));
  await act(async () => root.render(<CloudWorkspace w={w} overview={overview} plan={overview.plans[0]} launch={{ kind: "task", repo }}
    run={action => void action()} refresh={vi.fn()} connect={vi.fn()} />));
  await fill(document.querySelector('input[name="name"]')!, "Run tests");
  await fill(document.querySelector('input[name="branch"]')!, "release/v3");
  await click("Start task");
  expect(send).toHaveBeenLastCalledWith("create", expect.objectContaining({ project: "p", branch: "release/v3", audience: "private" }));
});

it("offers delivery only to a private GitHub task’s creator on a publishing service", async () => {
  const { render, calls } = fixture();
  for (const gate of [{ publishing: undefined }, { publishing: false }, { preview: true }, { local: true }, { demo: true }, { compute: false }]) {
    await render({}, gate);
    expect(button("Pull request")).toBeUndefined();
  }
  for (const m of [{ creator: "teammate" }, { audience: "workspace" }, { audience: "specific" }, { kind: "atom" }, { project: null }] as const) {
    await render(m);
    expect(button("Pull request")).toBeUndefined();
  }
  await render({}, {}, "");
  expect(button("Pull request")).toBeUndefined();
  await render();
  expect(button("Pull request")).toBeDefined();
  expect(calls).toEqual([]);
});

it("requires a reviewed snapshot and explicit consent for automatic tests and pushes", async () => {
  const { render, view, calls } = fixture();
  Object.assign(view, { state: "unpublished", head: "", number: undefined, url: undefined });
  await render();
  expect(document.querySelector('[role="log"]')?.textContent).toContain("8 tests passed");
  await click("Pull request");
  await click("Review changes");
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog.textContent).toContain("+new line");
  expect(dialog.textContent).toContain("carbon[bot]");
  expect(dialog.textContent).toContain("@ada");
  expect(button("Push and open draft PR")!.disabled).toBe(true);
  await fill(dialog.querySelector("input")!, "Fix ordering");
  expect(button("Push and open draft PR")!.disabled).toBe(false);
  const [draft, auto] = dialog.querySelectorAll<HTMLButtonElement>('[role="switch"]');
  expect(auto.getAttribute("aria-checked")).toBe("false");
  await act(async () => { draft.click(); auto.click(); });
  expect(button("Push and open ready PR")!.disabled).toBe(true);
  await fill(dialog.querySelector<HTMLInputElement>('[placeholder="pnpm test"]')!, "pnpm test");
  expect(calls).toEqual([["deliveryStatus", scope], ["deliveryDiff", scope]]);
  await click("Push and open ready PR");
  expect(calls.at(-1)).toEqual(["deliveryPublish", { ...scope, digest: "snapshot", head: "", title: "Fix ordering",
    draft: false, auto: true, testCommand: "pnpm test" }]);
  await click("Hold publishing");
  expect(button("Reply")).toBeUndefined();
  expect(button("Review update")).toBeUndefined();
  await click("Resume manually");
  expect(calls.slice(-2)).toEqual([["deliveryHold", { ...scope, hold: true }], ["deliveryHold", { ...scope, hold: false }]]);
  await click("Review update");
  expect(dialog.querySelector('[role="switch"]')?.getAttribute("aria-checked")).toBe("false");
  expect(button("Push update")!.disabled).toBe(true);
  await fill(dialog.querySelector("input")!, "Cover the edge case");
  await click("Push update");
  expect(calls.at(-1)).toEqual(["deliveryPublish", { ...scope, digest: "snapshot", head, title: "Cover the edge case", draft: false, auto: false }]);
});

it("asks to open a PR on the recovered commit without promising another push", async () => {
  const { render, view, calls } = fixture(true);
  Object.assign(view, { state: "unpublished", number: undefined, url: undefined });
  await render();
  await click("Pull request");
  await click("Review changes");
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog.textContent).toContain("+new line");
  expect(dialog.textContent).toContain(head.slice(0, 8));
  expect(dialog.textContent).not.toContain("to push");
  expect(dialog.textContent).not.toContain("commit and push");
  expect(button("Open draft PR")!.disabled).toBe(true);
  await fill(dialog.querySelector("input")!, "Fix ordering");
  expect(calls).toEqual([["deliveryStatus", scope], ["deliveryDiff", scope]]);
  await click("Open draft PR");
  expect(calls.at(-1)).toEqual(["deliveryPublish", { ...scope, digest: "snapshot", head, title: "Fix ordering", draft: true, auto: false }]);
});

it("lets the owner hold automatic pushes even when delivery status reports busy", async () => {
  const { render, calls } = fixture();
  await render({ state: "stopped" });
  vi.spyOn(cloud, "request").mockRejectedValueOnce(new Error("Delivery busy"));
  await click("Pull request");
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("Delivery busy");
  await click("Hold publishing");
  expect(calls.at(-1)).toEqual(["deliveryHold", { ...scope, hold: true }]);
  expect(button("Resume manually")).toBeDefined();
});

it("supports stopped tasks, binds replies and merge approval to the displayed head, and rejects unsafe links", async () => {
  const { render, view, calls } = fixture();
  await render({ state: "stopped" });
  await click("Pull request");
  expect(button("Review update")).toBeUndefined();
  expect(document.body.textContent).toContain("Open on GitHub");
  await click("Reply");
  await fill(document.querySelector("textarea")!, "Added coverage.");
  await click("Post reply on GitHub");
  expect(calls.at(-1)).toEqual(["deliveryReply", { ...scope, head, comment: 42, body: "Added coverage." }]);
  await click("Merge");
  expect(document.body.textContent).toContain(head);
  expect(calls.some(([action]) => action === "deliveryMerge")).toBe(false);
  const changed = "c".repeat(40);
  Object.assign(view, { head: changed, url: "https://github.com.evil.test/team/project/pull/7" });
  await click("Refresh");
  expect(document.body.textContent).not.toContain("Open on GitHub");
  expect(button("Confirm merge")).toBeUndefined();
  await click("Merge");
  await click("Confirm merge");
  expect(calls.at(-1)).toEqual(["deliveryMerge", { ...scope, head: changed, confirm: true }]);
  expect(button("Merge")).toBeUndefined();
});

it("blocks unverified merges and locks writes when the branch is stale", async () => {
  const { render, view } = fixture();
  await render();
  await click("Pull request");
  for (const blocked of [{ hold: true }, { draft: true }, { conflict: true }, { mergeable: false }, { head: "" },
    { checks: [] }, { checks: [...published.checks, { name: "Build", state: "pending" }] }]) {
    Object.assign(view, published, blocked);
    await click("Refresh");
    expect(button("Merge")!.disabled).toBe(true);
  }
  Object.assign(view, published, { state: "stale" });
  await click("Refresh");
  for (const label of ["Review update", "Reply", "Merge"]) expect(button(label)).toBeUndefined();
});
