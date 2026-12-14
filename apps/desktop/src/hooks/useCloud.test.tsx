// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useSessions } from "./useSessions";
import { LOCAL } from "@/lib/transport";
import { TooltipProvider } from "@/components/ui/tooltip";
import CloudSetup from "@/components/composer/CloudSetup";
import ProjectSelector from "@/components/composer/ProjectSelector";

vi.hoisted(() => vi.stubEnv("VITE_CARBON_CLOUD_URL", ""));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("@tauri-apps/api/core", async (original) => ({
  ...await original<typeof import("@tauri-apps/api/core")>(),
  invoke: (cmd: string, args: Request) => bridge(cmd, args),
}));

type Request = { requestId: string; server: string; cmd: string; args: Record<string, unknown> };
const local = { path: "/app", name: "App", space: null, lastSelected: "", folders: [], pinned: false, icon: null, color: null };
const remote = "/home/user/carbon-task";
const pending: { server: string; finish: () => void; fail: () => void }[] = [];
const sends: Request[] = [];
const discarded: string[] = [];
const logins = new Set(["claude_code"]);
const loginRequests: Request[] = [];
let probeFailure = false;
async function bridge(cmd: string, args: Request) {
  if (cmd === "prepare_cloud") {
    const server = `cloud-${args.requestId}`;
    return new Promise((resolve, reject) => pending.push({
      server, finish: () => resolve({ server, path: remote, branch: "topic" }), fail: () => reject("Clone failed"),
    }));
  }
  if (cmd === "discard_cloud") discarded.push(args.server);
  if (cmd === "run_server_login") loginRequests.push(args);
  if (cmd === "server_invoke") {
    if (args.cmd === "agent_accounts") {
      expect(args.server).toMatch(/^cloud-/);
      expect(args.args.cwd).toBe(remote);
      if (probeFailure) throw new Error("private probe output");
      return ["codex", "claude_code", "pi", "grok", "fx", "vibe"].map((harness) => ({
        harness, installed: true,
        accounts: harness === "pi" ? [] : [{ state: logins.has(harness) ? "logged_in" : "logged_out" }],
      }));
    }
    if (args.cmd === "list_projects") return [local];
    if (args.cmd === "update_project") return [{ ...local, path: remote }];
    if (args.cmd === "send_msg") {
      sends.push(args);
      return { issues: [], snapshot: null };
    }
    if (args.cmd.endsWith("_branches")) return { branches: ["topic"], current: "topic", dirty: 0 };
  }
  return [];
}

it("holds the draft through setup, ignores late results and routes only this task to the fresh checkout", async ({ onTestFinished }) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  onTestFinished(async () => {
    await act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });
  let app!: ReturnType<typeof useSessions>;
  function Composer() {
    app = useSessions();
    return <TooltipProvider>
      <ProjectSelector projects={app.machineProjects} value={app.projectPath} cloud={app.cloud}
        onSelect={app.handleSelectProject} onAttached={vi.fn()} />
      <CloudSetup cloud={app.cloud} />
    </TooltipProvider>;
  }
  const button = (label: string) => [...document.querySelectorAll("button")].find((b) =>
    b.getAttribute("aria-label") === label || b.textContent.startsWith(label))!;
  const click = async (label: string) => {
    await act(async () => button(label).click());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  };
  await act(async () => root.render(<Composer />));
  await click("Project, App");
  await click("Don't work in a project");
  await click("Run on, This computer");
  expect(button("Cloud").disabled).toBe(true);
  await click("Run on, This computer");
  await click("Choose project");
  await act(async () => document.querySelector<HTMLElement>('[role="option"]')!.click());
  await click("Run on, This computer");
  await click("Cloud");
  expect(pending).toHaveLength(1);
  expect(await app.handleSendMsg("too early")).toBe(false);
  await act(async () => app.cloud.cancel());
  await click("Run on, This computer");
  await click("Cloud");
  await act(async () => pending[0].finish());
  expect(app.cloud.state?.ready).toBeUndefined();
  expect(discarded).toContain(pending[0].server);
  await act(async () => pending[1].fail());
  expect(app.cloud.state?.error).toBe("Clone failed");
  expect(await app.handleSendMsg("failed")).toBe(false);
  expect(sends).toHaveLength(0);
  await act(async () => { void app.cloud.start(local.path); });
  await act(async () => app.setHarness("codex"));
  await act(async () => pending[2].finish());
  expect(host.textContent).toContain("Sign in to Codex on Cloud");
  expect(await app.handleSendMsg("missing login")).toBe(false);
  expect(sends).toHaveLength(0);
  for (const id of ["pi", "fx", "grok", "vibe"] as const) {
    await act(async () => app.setHarness(id));
    expect(app.cloud.state?.login).toMatchObject({ harness: id, canLogin: true });
    expect(await app.handleSendMsg("missing login")).toBe(false);
  }
  await act(async () => app.setHarness("claude_code"));
  expect(app.cloud.state?.ready?.server).toBe(pending[2].server);
  await act(async () => app.setHarness("codex"));
  expect(await app.handleSendMsg("still missing")).toBe(false);
  await click("Log in");
  expect(loginRequests).toMatchObject([{ server: pending[2].server, harness: "codex" }]);
  expect(await app.handleSendMsg("not signed in yet")).toBe(false);
  probeFailure = true;
  await click("Check again");
  expect(host.textContent).toContain("Couldn’t verify Codex sign-in");
  expect(host.textContent).not.toContain("private probe output");
  expect(await app.handleSendMsg("unverified")).toBe(false);
  probeFailure = false;
  logins.add("codex");
  await click("Check again");
  expect(pending).toHaveLength(3);
  expect(app.activeServer).toBe(pending[2].server);
  await act(async () => { expect(await app.handleSendMsg("edited")).toBe(true); });
  expect(sends[0]).toMatchObject({ server: pending[2].server, args: {
    prompt: "edited", cwd: remote, branch: "topic", useWorktree: false, isNewSession: true,
  } });
  expect(discarded).not.toContain(pending[2].server);
  await act(async () => { await app.handleSendMsg("follow-up"); });
  expect(sends[1]).toMatchObject({ server: pending[2].server, args: { isNewSession: false } });
  await act(async () => app.handleNewSession());
  expect(app.activeServer).toBe(LOCAL);
  expect(app.machineProjects).toHaveLength(1);
  await click("Run on, This computer");
  await click("Cloud");
  expect(pending[3].server).not.toBe(pending[2].server);
  await act(async () => app.handleSelectProject(null));
  expect(discarded).toContain(pending[3].server);
  await act(async () => { await app.handleSendMsg("scratch"); });
  expect(sends[2]).toMatchObject({ server: LOCAL, args: { cwd: "", useWorktree: false } });
});
