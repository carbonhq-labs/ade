// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { TooltipProvider } from "@/components/ui/tooltip";
import type { BoardOverview } from "@/lib/board/types";
import { invoke } from "@/lib/transport";
import { cloudDialog, loadOverview, openCloudSettings, request, signOut, signedIn } from "@/lib/workspaceCloud";

import NewAtomDialog from "./NewAtomDialog";

vi.hoisted(() => vi.stubEnv("VITE_CARBON_CLOUD_URL", "http://127.0.0.1:4719"));
vi.mock("@/lib/transport", async (original) => ({
  ...await original<typeof import("@/lib/transport")>(),
  invoke: vi.fn(),
  listen: vi.fn(async () => () => {}),
}));
vi.mock("./AtomAvatar", () => ({ default: () => null }));

/** What `board_overview` answers: an overview, or an error to throw. */
let board: BoardOverview | Error;
let root: ReturnType<typeof createRoot>;
const actions = vi.fn(async (command: string, _args: Record<string, unknown>): Promise<unknown> => {
  if (command === "atom_own_channel") return "atoms/scout";
  if (command === "atom_create") return "new-id";
  return null;
});
const created = vi.fn();

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  actions.mockClear();
  created.mockClear();
  vi.mocked(invoke).mockImplementation(async (command: string) => {
    if (command === "board_overview") {
      if (board instanceof Error) throw board;
      return board;
    }
    if (command === "agent_availability") return [{ harness: "claude_code", available: true }];
    return null;
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  if (signedIn()) await signOut();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

async function open(source?: { sessionId: string; title: string; projectPath: string }) {
  const container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  await act(async () => root.render(
    <TooltipProvider>
      <NewAtomDialog source={source} act={actions as never} harness="claude_code" agents={["claude_code"]} onClose={() => {}} onCreated={created} />
    </TooltipProvider>,
  ));
  // useBoardQuery reads on the next frame.
  await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
}

async function type(label: string, value: string) {
  const input = document.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const button = (name: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === name);
const click = async (el: Element | undefined) => {
  await act(async () => { (el as HTMLElement).click(); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
};

it("shows a failed first Board read on step one and still creates the Atom", async () => {
  board = new Error("Board isn't running.");
  await open();
  expect(document.querySelector('[role="note"]')?.textContent).toBe(
    "Couldn't read Board's channels: Board isn't running. You can add channels from the Atom's panel later.",
  );
  expect(document.body.textContent).not.toContain("Step 1 of 2");
  await type("Atom name", "Offie");
  await click(button("Create"));
  expect(actions).toHaveBeenCalledWith("atom_create", expect.objectContaining({ name: "Offie", follows: [] }));
  expect(actions).not.toHaveBeenCalledWith("atom_own_channel", expect.anything());
  expect(created).toHaveBeenCalledWith("new-id");
});

it("retries the thread reference without creating a second Atom", async () => {
  board = { state: "off", channels: [], counts: { inbox: 0, threads: 0, mentions: 0, tasks: 0 } };
  await open({ title: "Review", sessionId: "source-id", projectPath: "/demo/ade" });
  expect(document.body.textContent).toContain("Transform into Atom");
  actions.mockResolvedValueOnce("new-id").mockRejectedValueOnce(new Error("Write failed"));
  await click(button("Create"));
  expect(created).not.toHaveBeenCalled();
  expect(actions).toHaveBeenCalledWith("atom_create", expect.objectContaining({ name: "Review", harness: "claude_code" }));
  await click(button("Retry"));
  expect(actions.mock.calls.map(([command]) => command)).toEqual(["atom_create", "atom_write_memory", "atom_write_memory"]);
  expect(actions).toHaveBeenLastCalledWith("atom_write_memory", expect.objectContaining({
    id: "new-id", text: expect.stringContaining("carbon session read source-id"),
  }));
  expect(created).toHaveBeenCalledWith("new-id");
});

it("says nothing on step one when Board is switched off", async () => {
  board = { state: "off", channels: [], counts: { inbox: 0, threads: 0, mentions: 0, tasks: 0 } };
  await open();
  expect(document.querySelector('[role="note"]')).toBeNull();
  expect(button("Create")).toBeDefined();
});

it("leaves the new Atom's own channel out of the Board step", async () => {
  const counts = { inbox: 0, threads: 0, mentions: 0, tasks: 0 };
  const channel = (path: string) => ({ path, shared: false, readers: [], unread: 0, followers: [] });
  board = { state: "on", channels: [channel("atoms/scout"), channel("atoms/rover"), channel("dev")], counts };
  await open();
  expect(document.querySelector('[role="note"]')).toBeNull();
  await type("Atom name", "Scout");
  await click(button("Next"));
  expect(actions).toHaveBeenCalledWith("atom_own_channel", { name: "Scout" });
  await click(document.querySelector('[role="combobox"][aria-label="Channels to follow"]')!);
  const options = [...document.querySelectorAll('[role="option"]')].map((o) => o.textContent);
  expect(options).toEqual(["Private channel, atoms/rover", "Private channel, dev"]);
});

it("shows Cloud on paid plans and sends missing connections to Accounts", async ({ onTestFinished }) => {
  board = { state: "off", channels: [], counts: { inbox: 0, threads: 0, mentions: 0, tasks: 0 } };
  let paid = false;
  const connections: string[] = [];
  vi.stubGlobal("fetch", async () => Response.json({
    user: { id: "user" }, plans: [{ id: "plus" }], agents: { claude_code: ["anthropic"] }, connections,
    workspaces: [{ id: "team", plan: paid ? "plus" : null }],
  }, { headers: { "set-auth-token": "fixture" } }));
  const settings = vi.fn();
  const launch = vi.fn();
  onTestFinished(openCloudSettings.subscribe(settings));
  onTestFinished(cloudDialog.subscribe(launch));
  await request("api/auth/sign-in/email", {});
  await loadOverview();
  await open();
  expect(button("Create in Carbon Cloud")).toBeUndefined();
  paid = true;
  await act(async () => { await loadOverview(); });
  await click(button("Create in Carbon Cloud"));
  expect(settings).toHaveBeenCalledWith("accounts");
  expect(launch).not.toHaveBeenCalled();
  connections.push("anthropic");
  await act(async () => { await loadOverview(); });
  await type("Atom name", "Scout");
  await click(button("Create in Carbon Cloud"));
  expect(launch).toHaveBeenCalledWith({ kind: "atom", name: "Scout" });
});
