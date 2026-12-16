// @vitest-environment happy-dom
import { act, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import FirstLaunch from "@/components/onboarding/FirstLaunch";
import { AccountSettings } from "@/components/settings/CloudPreferences";
import { hasWorkspace, hostedHandoff, loadOverview, openCloudTask, request, signedIn, signOut, useCloudAccount, useCloudPlan } from "@/lib/workspaceCloud";
import { CloudTaskChat, CloudTaskRows } from "./CloudTaskChat";

vi.hoisted(() => vi.stubEnv("VITE_CARBON_CLOUD_URL", "https://cloud.example.test"));
vi.mock("@/lib/servers", () => ({ useServers: () => [], serverName: () => "This computer" }));

const handoff = "https://cloud.example.test/handoff/" + "a_-".repeat(14) + "A";

it("accepts only a canonical HTTPS handoff on the configured host", () => {
  expect(hostedHandoff(handoff)).toBe(true);
  for (const url of [handoff + "?", handoff + "#", handoff + "/more", handoff.slice(0, -1), handoff + "a",
    handoff.replace("https:", "http:"), handoff.replace("cloud.", "user@cloud."), handoff.replace(".test", ".test:444"),
    handoff.replace(".test", ".test.evil"), handoff.replace("/handoff", "/other/../handoff"), handoff.replace("/handoff", "/portal")]) {
    expect(hostedHandoff(url)).toBe(false);
  }
});

function Desktop() {
  const { w, overview } = useCloudAccount("tasks");
  const [selected, select] = useState("");
  useEffect(() => openCloudTask.subscribe(select), []);
  const m = w?.machines.find(m => m.id === selected);
  const legacy = useCloudAccount();
  const paid = useCloudPlan();
  return <>
    {(paid || legacy.w || legacy.ready) && <p>Legacy tools</p>}
    {w?.plan && overview && <CloudTaskRows w={w} search="" selected={selected} />}
    {w && overview && m && <CloudTaskChat w={w} m={m} overview={overview} close={() => select("")} />}
    <AccountSettings />
  </>;
}

let root: ReturnType<typeof createRoot>;
afterEach(async () => {
  if (root) await act(() => root.unmount());
  document.body.replaceChildren();
  if (signedIn()) await signOut();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function fixture() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.setItem("carbon.cloud-onboarding.complete", "2");
  root = createRoot(document.body.appendChild(document.createElement("div")));
  const catalog = { hosted: { enrollment: true, checkout: true, setup: true }, local: false, compute: false,
    plans: [{ id: "plus", name: "Carbon Plus", minutes: 30000, dollars: 20 }], agents: { claude_code: ["anthropic"] },
    sizes: [{ id: "default", ram: 8, cpu: 2, weight: 2 }], providers: [] };
  const state = { name: "", paid: false, project: false, task: false, owner: true, user: "sam", connected: false,
    portalAvailable: false, ticket: Promise.resolve("fixture-ticket") };
  const calls: { path: string; auth: string; data: object }[] = [];
  const open = vi.spyOn(window, "open").mockReturnValue(null);
  vi.stubGlobal("fetch", async (address: string, init: RequestInit) => {
    const path = new URL(address).pathname;
    const data = JSON.parse(String(init.body ?? "{}"));
    calls.push({ path, data, auth: new Headers(init.headers).get("authorization") ?? "" });
    switch (path) {
      case "/plans": return Response.json(catalog);
      case "/onboarding/start":
      case "/onboarding/finish":
      case "/api/auth/sign-out": return Response.json({});
      case "/api/auth/sign-in/email": return Response.json({}, { headers: { "set-auth-token": "fixture-session" } });
      case "/onboarding/workspace":
        state.name = data.name;
        return Response.json({ id: "team" });
      case "/overview": return Response.json({ ...catalog, user: { id: state.user, name: "Sam", email: "sam@example.test" },
        privateTasks: true, connections: [], versions: state.connected ? { anthropic: "model-v1", github: "token-v1" } : {},
        workspaces: state.name ? [{ id: "team", name: state.name, plan: state.paid ? "plus" : null, billing: state.paid,
          owner: state.owner, portalAvailable: state.portalAvailable, reserved: 75,
          projects: state.project ? [{ id: "repo", repo: "sam/app", branch: "trunk", setupVersion: 2 }] : [],
          machines: state.task ? [{ id: "task", name: "Inspect", kind: "task", creator: "sam", project: "repo", size: "default",
            audience: "private", state: "running" }] : [] }] : [] });
      case "/checkout": return Response.json({ url: handoff });
      case "/portal": return Response.json({ url: handoff + "?unexpected" });
      case "/onboarding/setup": return Response.json({ ticket: await state.ticket });
      case "/provision":
        state.project = state.connected = true;
        return Response.json({ id: "repo" });
      case "/desktop/create":
        state.task = true;
        return Response.json({ state: "queued" });
      case "/desktop/receipt": return Response.json({ requestId: data.requestId, action: "create", state: "succeeded", taskId: "task" });
      case "/desktop/read": return Response.json({ working: false, tasks: [], messages: [{ role: "assistant", text: "Ready to go" }] });
      default: throw new Error("Unexpected request: " + path);
    }
  });
  return { calls, open, state, catalog };
}

async function click(label: string) {
  const button = [...document.querySelectorAll("button")].find(b => b.textContent.trim() === label);
  expect(button, label).toBeDefined();
  await act(async () => button!.click());
}

async function fill(name: string, value: string) {
  const input = document.querySelector<HTMLInputElement>(`[name="${name}"], [aria-label="${name}"]`)!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("uses verified signup, refreshes payment without sync and provisions with a ticket, not the login", async () => {
  const { calls, open, state } = fixture();
  await act(async () => root.render(<FirstLaunch><Desktop /></FirstLaunch>));
  await click("Create an account");
  await fill("email", "sam@example.test");
  await click("Send verification code");
  await fill("code", "fixture-code");
  await fill("name", "Sam");
  await fill("password", "fixture-password");
  await click("Verify and create account");
  await fill("value", "Studio");
  await click("Create workspace");
  expect(document.body.textContent).toContain("charge you monthly for Studio (sam@example.test)");
  expect(document.body.textContent).not.toMatch(/Atoms|sandbox|shared projects/i);
  await click("Get Carbon Plus");
  expect(open).toHaveBeenCalledExactlyOnceWith(handoff, "_blank", "noopener,noreferrer");
  await click("Check payment");
  expect(document.body.textContent).not.toContain("Set up private project");
  state.paid = true;
  await click("Check payment");
  expect(document.body.textContent).toContain("29,998");
  expect(hasWorkspace("sam", "team")).toBe(false);
  await click("Manage subscription");
  expect(open).toHaveBeenCalledTimes(1);
  expect(document.body.textContent).toContain("Couldn’t verify the hosted billing link");
  await click("Set up private project");
  await fill("repo", "sam/app");
  await fill("branch", "trunk");
  await fill("anthropic", "fixture-model");
  await fill("github", "fixture-github");
  await fill("initialize", "pnpm i");
  await click("Add environment variable");
  await fill("name-0", "EXAMPLE");
  await fill("value-0", "fixture-variable");
  await act(async () => { await loadOverview(); });
  expect(document.querySelectorAll('input[type="password"][autocomplete="off"]')).toHaveLength(3);
  await click("Create private project");
  expect(calls.filter(c => c.path === "/onboarding/setup" || c.path === "/provision")).toEqual([
    { path: "/onboarding/setup", auth: "Bearer fixture-session", data: { workspace: "team" } },
    { path: "/provision", auth: "Bearer fixture-ticket", data: { repo: "sam/app", branch: "trunk", anthropic: "fixture-model",
      github: "fixture-github", initialize: "pnpm i", variables: { EXAMPLE: "fixture-variable" } } },
  ]);
  expect(document.body.textContent).toContain("sam/app is ready");
  await click("Continue");
  await click("Skip for now");
  await click("Skip tour");
  await click("Skip local setup");
  expect(document.body.textContent).not.toMatch(/Legacy tools|sandbox|Atoms/i);
  await click("New private task");
  expect(document.body.textContent).toContain("Private Boat machine · Each minute uses 2 minutes from Studio’s Carbon Plus allowance.");
  expect(document.body.textContent).toContain("Anthropic bills model usage separately to the account behind your API key.");
  await fill("Task", "Inspect");
  await click("Start task");
  expect(calls.find(c => c.path === "/desktop/create")?.data).toMatchObject({ workspace: "team", project: "repo", size: "default",
    prompt: "Inspect", consent: { model: "model-v1", github: "token-v1", setup: 2, weight: 2, branch: "trunk", copy: null } });
  expect(document.body.textContent).toContain("Ready to go");
  expect(document.body.textContent).not.toContain("Stop machine");
  for (const path of ["/api/auth/sign-up/email", "/workspace", "/sync", "/accountDetails", "/create", "/read"]) {
    expect(calls.map(c => c.path)).not.toContain(path);
  }
  for (let i = 0; i < localStorage.length; i++) expect(localStorage.getItem(localStorage.key(i)!)).not.toContain("fixture-");
});

it("preserves the draft and requires a new size when the worker's rates change", async () => {
  const { state, catalog } = fixture();
  Object.assign(state, { name: "Studio", paid: true, connected: true, project: true });
  await request("api/auth/sign-in/email", {});
  await loadOverview();
  await act(async () => root.render(<Desktop />));
  await click("New private task");
  await fill("Task", "Keep this draft");
  catalog.sizes = [{ id: "large", ram: 16, cpu: 4, weight: 4 }];
  await act(async () => { await loadOverview(); });
  expect(document.querySelector<HTMLTextAreaElement>('[aria-label="Task"]')?.value).toBe("Keep this draft");
  expect(document.querySelector('[aria-label="Machine size"]')?.textContent).toContain("Choose a size");
  expect([...document.querySelectorAll("button")].find(b => b.textContent.trim() === "Start task")?.disabled).toBe(true);
});

it("keeps the customer portal available without a verified plan or a live worker", async () => {
  const { state, catalog, calls } = fixture();
  Object.assign(state, { name: "Studio", portalAvailable: true });
  catalog.sizes = [];
  await request("api/auth/sign-in/email", {});
  await loadOverview();
  await act(async () => root.render(<Desktop />));
  expect(document.body.textContent).toContain("Machines unavailable");
  await click("Get Carbon Plus");
  expect(calls.some(c => c.path === "/checkout")).toBe(false);
  await click("Manage subscription");
  expect(calls.some(c => c.path === "/portal")).toBe(true);
  state.owner = false;
  await act(async () => { await loadOverview(); });
  expect(document.body.textContent).not.toContain("Manage subscription");
});

it("reuses saved credentials from New private task and abandons an outstanding ticket on account change", async () => {
  const { state, calls } = fixture();
  Object.assign(state, { connected: true, name: "Studio", paid: true });
  await request("api/auth/sign-in/email", {});
  await loadOverview();
  await act(async () => root.render(<Desktop />));
  await click("New private task");
  expect(document.querySelector('input[type="password"]')).toBeNull();
  let release!: (ticket: string) => void;
  state.ticket = new Promise(resolve => { release = resolve; });
  await fill("repo", "sam/app");
  await click("Create private project");
  expect(calls.map(c => c.path)).toContain("/onboarding/setup");
  state.user = "other";
  await act(async () => { await loadOverview(); });
  await act(async () => release("old-ticket"));
  expect(calls.map(c => c.path)).not.toContain("/provision");
  state.ticket = Promise.resolve("new-ticket");
  await click("New private task");
  await fill("repo", "sam/app");
  await click("Create private project");
  expect(calls.find(c => c.path === "/provision")).toEqual({ path: "/provision", auth: "Bearer new-ticket",
    data: { repo: "sam/app", branch: "", initialize: "", variables: {} } });
  expect(document.body.textContent).toContain("Start task");
});
