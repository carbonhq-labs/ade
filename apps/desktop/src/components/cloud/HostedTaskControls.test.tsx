// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import * as cloud from "@/lib/workspaceCloud";
import { CloudTaskChat, CloudTaskRows } from "./CloudTaskChat";
import WorkspaceSetup from "./WorkspaceSetup";

vi.hoisted(() => vi.stubEnv("VITE_CARBON_CLOUD_URL", "http://127.0.0.1:4719"));

type Submission = { requestId: string; workspace: string; action: string; data: Record<string, unknown> };
let root: ReturnType<typeof createRoot>;
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.restoreAllMocks();
  if (cloud.signedIn()) await cloud.signOut();
  localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const button = (name: string) => [...document.querySelectorAll("button")].find(b => (b.getAttribute("aria-label") || b.textContent.trim()) === name);
async function click(name: string) {
  expect(button(name), name).toBeDefined();
  await act(async () => button(name)!.click());
}
async function fill(selector: string, value: string) {
  const input = document.querySelector<HTMLInputElement>(selector)!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const grant = "grant-id";
const email = "ada@example.test";
const price = { size: "small", weight: 2 };
const head = "a".repeat(40);
const pr = {
  repo: "sam/site", base: "main", baseSha: "b".repeat(40), branch: "carbon/task", author: "carbon[bot]", login: "sam",
  state: "open", number: 7, head, draft: false, mergeable: true, checks: [{ name: "CI", state: "success" }],
  reviews: [{ author: "bob", state: "COMMENTED", body: "More tests?", comment: 42 }],
  conflict: false, hold: false, auto: false, rounds: 0, activity: [],
};
const link = { id: "link", port: 3000, shared: true, url: "https://app.preview.test" };
function fixture(owner = true) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  const m = { id: "task", kind: "task", name: "Build", creator: "sam", project: "site", audience: "private",
    state: "running", size: "small", publishable: true, ...(!owner && { handoff: { grant } }) } as cloud.Machine;
  const w: cloud.Workspace = { id: "team", name: "Studio", owner, plan: owner ? "plus" : null, machines: [m],
    verifiedUntil: Math.floor(Date.now() / 1000) + 120, members: [], used: 0, reserved: 0, expires: null,
    billing: false, sources: [], invites: [], defaultSharing: "private", mySharing: "inherit",
    projects: [{ id: "site", repo: pr.repo, creator: "sam", audience: "private", users: [] }] };
  const overview = { user: { id: owner ? "sam" : "ada", name: "Sam" }, hosted: { enrollment: true, setup: true, checkout: true },
    privateTasks: true, workflows: true, delivery: true, publishing: true, compute: false, portPreviews: true, workspaces: [w],
    versions: owner ? { anthropic: "model", github: "git" } : {}, plans: [{ id: "plus", name: "Plus", minutes: 30000, dollars: 20 }], sizes: [{ id: price.size, weight: price.weight }],
  } as cloud.Overview;
  vi.spyOn(cloud, "useCloudAccount").mockImplementation(() => ({ w, overview, ready: false, signup: null, hasSession: true, plan: overview.plans.find(p => p.id === w.plan) }));
  vi.spyOn(cloud, "signedIn").mockReturnValue(true);
  const refresh = vi.spyOn(cloud, "loadOverview").mockResolvedValue(overview);
  const external = vi.spyOn(cloud, "external").mockReturnValue(undefined);
  const execute = vi.fn<(action: string, data: object) => unknown>(() => undefined);
  const receipt = vi.fn<() => unknown>(() => ({ state: "succeeded" }));
  const request = vi.spyOn(cloud, "request").mockImplementation(async (path, body) => {
    if (path === "desktop/read") return { working: false, tasks: [], messages: [{ role: "assistant", text: "Built" }] };
    if (path === "workflows/receipt") return receipt();
    if (path === "team/revoke") return {};
    if (path !== "workflows/submit") throw Error(`Unexpected request: ${path}`);
    const { action, data } = body as Submission;
    return { state: "succeeded", result: execute(action, data) };
  });
  const submissions = () => request.mock.calls.filter(([path]) => path === "workflows/submit").map(([, data]) => data as Submission);
  const submitted = (action: string, data: object = {}) => {
    const latest = submissions().at(-1)!;
    expect(latest).toEqual({ action, data: { id: m.id, ...data }, workspace: w.id, requestId: expect.stringMatching(/^[a-f0-9-]{36}$/) });
    return latest.requestId;
  };
  const render = () => act(async () => root.render(<CloudTaskChat w={w} m={m} overview={overview} close={vi.fn()} />));
  const rows = () => act(async () => root.render(<CloudTaskRows w={w} search="" selected="" />));
  return { render, rows, submissions, submitted, request, refresh, external, execute, receipt, w, m, overview };
}

it("requires hosted delivery, publishing and task eligibility without a handoff", async () => {
  const { overview, m, render, request } = fixture();
  for (const gate of ["delivery", "workflows", "hosted"] as const) {
    const profile = { ...overview };
    delete overview[gate];
    await render();
    expect(document.body.textContent).not.toMatch(/Pull request|Previews|Share task|Stop machine/);
    Object.assign(overview, profile);
  }
  overview.publishing = false;
  await render();
  expect(button("Pull request")).toBeUndefined();
  overview.publishing = true;
  m.publishable = false;
  await render();
  expect(button("Pull request")).toBeUndefined();
  m.publishable = true;
  m.handoff = { grant, email };
  overview.portPreviews = false;
  await render();
  expect(document.body.textContent).not.toMatch(/Pull request|Previews/);
  expect(request.mock.calls.every(([path]) => path === "desktop/read")).toBe(true);
});

it("requires an exact-head confirmation and recovers a lost merge acknowledgement without submitting twice", async () => {
  const { render, execute, receipt, submissions, submitted, request, refresh } = fixture();
  const changed = "c".repeat(40);
  const view = { ...pr };
  execute.mockImplementation(action => {
    if (action === "deliveryMerge") throw Error("Lost ack");
    if (action === "deliveryDiff") return { ...view, change: { diff: "+test", digest: "hash", files: ["app.ts"] } };
    return { ...view };
  });
  receipt.mockImplementationOnce(() => { throw Error("offline"); }).mockReturnValue({ state: "succeeded", result: { ...pr, state: "merged" } });
  await render();
  await click("Pull request");
  submitted("deliveryStatus");
  await click("Review update");
  submitted("deliveryDiff");
  expect(document.body.textContent).toContain("+test");
  await fill('[role="dialog"] input', "Publish test");
  await act(async () => document.querySelector<HTMLButtonElement>('[role="switch"]')!.click());
  expect(document.body.textContent).toContain("2× workspace minutes");
  await fill('[placeholder="pnpm test"]', "pnpm test");
  await click("Push update");
  submitted("deliveryPublish", { head, digest: "hash", title: "Publish test", draft: false, auto: true, testCommand: "pnpm test" });
  await click("Reply");
  await fill('[role="dialog"] textarea', "Added tests");
  await click("Post reply on GitHub");
  submitted("deliveryReply", { head, comment: 42, body: "Added tests" });
  await click("Hold publishing");
  submitted("deliveryHold", { hold: true });
  await click("Merge");
  expect(document.body.textContent).toContain(head);
  view.head = changed;
  await click("Refresh");
  expect(button("Confirm merge")).toBeUndefined();
  await click("Merge");
  await click("Confirm merge");
  const requestId = submitted("deliveryMerge", { head: changed, confirm: true });
  expect(localStorage.getItem(localStorage.key(0)!)).toBe(JSON.stringify(requestId));
  expect(button("Check receipt")).toBeDefined();
  await click("Check receipt");
  expect(request).toHaveBeenLastCalledWith("workflows/receipt", { workspace: "team", requestId });
  expect(submissions().filter(s => s.action === "deliveryMerge")).toHaveLength(1);
  expect(document.body.textContent).toContain("merged");
  expect(localStorage.length).toBe(0);
  expect(refresh).toHaveBeenCalled();
});

it("holds publishing before a busy worker answers status and ignores its stale result", async () => {
  const { render, request, submitted, execute, receipt } = fixture();
  await render();
  vi.useFakeTimers();
  request.mockResolvedValueOnce({ state: "claimed" });
  await click("Pull request");
  const requestId = submitted("deliveryStatus");
  execute.mockReturnValue({ ...pr, hold: true });
  await click("Hold publishing");
  expect(submitted("deliveryHold", { hold: true })).not.toBe(requestId);
  expect(localStorage.getItem(localStorage.key(0)!)).toBe(JSON.stringify(requestId));
  receipt.mockReturnValueOnce({ state: "succeeded", result: { ...pr, auto: true } });
  await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
  expect(button("Resume manually")).toBeDefined();
  expect(button("Hold publishing")).toBeUndefined();
  expect(localStorage.length).toBe(0);
});

it("pins grant consent to email, rate and revision, revokes directly while stopped and confirms resume separately", async () => {
  const { render, m, overview, submitted, request } = fixture();
  await render();
  await click("Share task");
  expect(document.body.textContent).toMatch(/entire task.*environment.*Publishing pauses/);
  await fill('[name="email"]', email);
  const consent = () => act(async () => document.querySelector<HTMLInputElement>('[type="checkbox"]')!.click());
  expect(button("Grant access")!.disabled).toBe(true);
  await consent();
  overview.sizes[0].weight = 3;
  await render();
  expect(button("Grant access")!.disabled).toBe(true);
  await consent();
  m.accessRevision = 3;
  await render();
  expect(button("Grant access")!.disabled).toBe(true);
  await consent();
  await click("Grant access");
  submitted("teamGrant", { confirm: true, email, size: "small", weight: 3, accessRevision: 3 });
  m.handoff = { email, grant };
  await render();
  expect(document.body.textContent).toContain(email);
  await click("Close");
  await click("Stop machine");
  submitted("taskStop");
  m.state = "stopped";
  await render();
  await click("Manage access");
  await click("Revoke access");
  expect(request).toHaveBeenCalledWith("team/revoke", { workspace: "team", id: m.id, grant });
  await click("Close");
  await click("Resume machine");
  expect(document.body.textContent).toContain("3× workspace minutes");
  await click("Confirm resume");
  submitted("taskResume", { confirm: true, size: "small", weight: 3 });
});

it("queues owner preview actions without inspect or implicit preview sharing", async () => {
  const { render, m, execute, submitted, external } = fixture();
  const links: typeof link[] = [];
  execute.mockImplementation((action, data) => {
    if (action === "previewList") return structuredClone(links);
    if (action === "previewOpen") return { url: "https://other.preview.test/_carbon/open#ticket" };
    if (action === "previewCreate") links.push({ ...link, shared: false });
    if (action === "previewShare") links[0].shared = (data as typeof link).shared;
    if (action === "previewRevoke") links.pop();
  });
  await render();
  await click("Previews");
  submitted("previewList");
  expect(document.body.textContent).not.toMatch(/Browser|Desktop|Inspect/);
  await click("Create link");
  expect(execute).toHaveBeenCalledWith("previewCreate", { id: m.id, port: link.port });
  expect(button("Share")).toBeUndefined();
  await click("Open");
  submitted("previewOpen", { preview: link.id });
  expect(external).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain("Unexpected preview host");
  m.handoff = { email, grant };
  await render();
  await click("Previews");
  await click("Share");
  expect(document.body.textContent).toContain(email);
  m.handoff = { email, grant: "new-grant" };
  await render();
  expect(button("Share preview")).toBeUndefined();
  await click("Previews");
  expect(button("Share preview")).toBeUndefined();
  await click("Share");
  await click("Share preview");
  expect(execute).toHaveBeenCalledWith("previewShare", { id: m.id, preview: link.id, shared: true, grant: "new-grant" });
  await click("Make private");
  expect(execute).toHaveBeenCalledWith("previewShare", { id: m.id, preview: link.id, shared: false });
  await click("Revoke");
  await click("Revoke link");
  expect(execute).toHaveBeenCalledWith("previewRevoke", { id: m.id, preview: link.id });
  expect(document.body.textContent).toContain("No links yet");
});

it("shows only the named task and shared previews to a recipient and recovers a reply after reopening", async () => {
  const { render, rows, execute, receipt, submitted, request, external, w, m, overview } = fixture(false);
  w.machines.push({ ...m, id: "other", name: "Other", handoff: undefined }, { ...m, id: "atom", name: "Atom", kind: "atom" });
  execute.mockImplementation(action => {
    if (action === "previewList") return [link, { ...link, id: "secret", port: 4000, shared: false }];
    if (action === "previewOpen") return { url: `${link.url}/_carbon/open#ticket` };
    throw Error("Lost ack");
  });
  receipt.mockImplementationOnce(() => { throw Error("offline"); });
  await rows();
  expect(document.body.textContent).toContain("Build");
  expect(document.body.textContent).not.toMatch(/Other|Atom|New private task|Automations|Private reviews/);
  await render();
  expect(request).toHaveBeenCalledWith("desktop/read", { workspace: w.id, id: m.id, project: m.project });
  expect(document.body.textContent).not.toMatch(/Stop machine|Resume|Pull request|Share task/);
  expect(document.body.textContent).toContain("owner’s Anthropic API key and 2× workspace minutes");
  await click("Previews");
  expect(document.body.textContent).not.toMatch(/Create link|:4000|Make private|Revoke/);
  await click("Open");
  submitted("previewOpen", { preview: link.id });
  expect(external).toHaveBeenCalledWith(`${link.url}/_carbon/open#ticket`);
  await click("Close");
  await fill('[aria-label="Message"]', "Private message");
  await click("Send");
  const requestId = submitted("teamReply", { prompt: "Private message", grant });
  expect(localStorage.length).toBe(1);
  expect(localStorage.getItem(localStorage.key(0)!)).toBe(JSON.stringify(requestId));
  await rows();
  await render();
  expect(request).toHaveBeenCalledWith("workflows/receipt", { workspace: w.id, requestId });
  expect(execute.mock.calls.filter(([action]) => action === "teamReply")).toHaveLength(1);
  expect(localStorage.length).toBe(0);
  m.state = "stopped";
  await render();
  expect(button("Resume machine")).toBeUndefined();
  expect(button("Send")).toBeUndefined();
  overview.workflows = false;
  expect(cloud.isCloudConversation(m, overview)).toBe(false);
  overview.workflows = true;
  w.projects[0].audience = "workspace";
  expect(cloud.isCloudConversation(m, overview)).toBe(false);
});

it("lets a verified recipient continue without buying a plan and switch workspaces later", async () => {
  const { overview, w, rows } = fixture(false);
  expect(cloud.hasTaskAccess(w, overview)).toBe(true);
  expect(cloud.hasTaskAccess({ ...w, owner: true }, overview)).toBe(false);
  expect(cloud.hasTaskAccess({ ...w, machines: [] }, overview)).toBe(false);
  const next = vi.fn();
  await act(async () => root.render(<WorkspaceSetup onFree={next} />));
  expect(document.body.textContent).not.toMatch(/Create workspace|Manage subscription|Checkout|project/);
  await click("Continue");
  expect(next).toHaveBeenCalled();
  await act(async () => root.render(<WorkspaceSetup />));
  await click("Create my own workspace");
  expect(button("Create workspace")).toBeDefined();
  await click("Back");
  expect(document.body.textContent).toContain("Tasks shared with you");
  overview.workspaces.unshift({ ...w, plan: "plus", id: "mine", owner: true, name: "Personal", machines: [] });
  const select = vi.spyOn(cloud, "selectWorkspace").mockImplementation(() => {});
  await rows();
  await act(async () => { button("Switch workspace")!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })); });
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(o => o.textContent?.startsWith("Personal"));
  await act(async () => option!.click());
  expect(select).toHaveBeenCalledWith("mine");
});

it("shows suspended task access only to unpaid hosted delivery owners with handoffs", async () => {
  const { overview, w, request } = fixture();
  overview.hosted!.checkout = false;
  const render = () => act(async () => root.render(<WorkspaceSetup />));
  const handoffs = [{ id: "task", grant, email }];
  w.handoffs = handoffs;
  await render();
  expect(document.body.textContent).not.toContain(email);
  w.plan = null;
  w.owner = false;
  await render();
  expect(document.body.textContent).not.toContain(email);
  w.owner = true;
  overview.delivery = false;
  await render();
  expect(document.body.textContent).not.toContain(email);
  overview.delivery = true;
  w.handoffs = [];
  await render();
  expect(document.body.textContent).not.toContain("Shared tasks");
  w.handoffs = handoffs;
  await render();
  expect(document.body.textContent).toContain("Hosted checkout is unavailable");
  expect(document.body.textContent).toMatch(/access is suspended.*renew.*revoke/);
  expect(document.body.textContent).toContain(email);
  expect(request).not.toHaveBeenCalled();
});

it("confirms the exact suspended handoff, revokes directly and refreshes before renewal", async () => {
  const { overview, w, request, refresh, external } = fixture();
  w.billing = true;
  w.plan = null;
  w.machines = [];
  w.projects = [];
  w.handoffs = [{ id: "first", grant, email }, { id: "second", grant: "old-grant", email }];
  const render = () => act(async () => root.render(<WorkspaceSetup />));
  await render();
  refresh.mockClear();
  expect(button("Manage subscription")).toBeDefined();
  const revoke = `Revoke access for ${email} to task second`;
  await click(revoke);
  expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain(`${email} won’t regain access to task second`);
  await click("Cancel");
  await click(revoke);
  w.handoffs[1].grant = "replacement-grant";
  await render();
  expect(button("Revoke access")).toBeUndefined();
  expect(request).not.toHaveBeenCalled();
  await click(revoke);
  expect(document.body.innerHTML).not.toContain("replacement-grant");
  request.mockRejectedValueOnce(new Error("replacement-grant"));
  await click("Revoke access");
  expect(document.body.textContent).toContain("Couldn’t confirm revocation");
  expect(document.body.innerHTML).not.toContain("replacement-grant");
  expect(refresh).toHaveBeenCalledTimes(1);
  await click(revoke);
  refresh.mockImplementationOnce(async () => {
    w.handoffs = w.handoffs!.slice(0, 1);
    return overview;
  });
  await click("Revoke access");
  expect(request).toHaveBeenCalledTimes(2);
  expect(request).toHaveBeenLastCalledWith("team/revoke", { workspace: w.id, id: "second", grant: "replacement-grant" });
  expect(refresh).toHaveBeenCalledTimes(2);
  expect(button(revoke)).toBeUndefined();
  expect(button(`Revoke access for ${email} to task first`)).toBeDefined();
  expect(external).not.toHaveBeenCalled();
  expect(localStorage.length).toBe(0);
});

it("removes a virtual workspace at verification expiry even with an unpaid personal workspace selected", async () => {
  const { overview, w } = fixture(false);
  vi.restoreAllMocks();
  vi.useFakeTimers();
  const personal = { ...w, id: "mine", name: "Personal", owner: true, machines: [], projects: [] };
  overview.workspaces.unshift(personal);
  vi.stubGlobal("fetch", async (url: string) => {
    const path = new URL(url).pathname;
    if (path === "/api/auth/sign-in/email") return Response.json({}, { headers: { "set-auth-token": "fixture-session" } });
    if (path === "/overview") return Response.json(overview);
    if (path === "/api/auth/sign-out") return Response.json({});
    throw Error(`Unexpected request: ${path}`);
  });
  function Tasks() {
    const { w: selected, overview: account } = cloud.useCloudAccount("tasks");
    return selected && cloud.hasTaskAccess(selected, account) ?
      <CloudTaskRows w={selected} selected="" search="" /> : <p>No tasks</p>;
  }
  await cloud.request("api/auth/sign-in/email", {});
  await cloud.loadOverview();
  cloud.selectWorkspace(personal.id);
  await act(async () => root.render(<Tasks />));
  expect(document.body.textContent).toContain("Build");
  const remaining = w.verifiedUntil! * 1000 - Date.now();
  await act(async () => { await vi.advanceTimersByTimeAsync(remaining - 1); });
  expect(document.body.textContent).toContain("Build");
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  expect(document.body.textContent).toBe("No tasks");
});
