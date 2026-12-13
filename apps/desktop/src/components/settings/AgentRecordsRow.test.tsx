// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { invoke } from "@/lib/transport";
import AgentRecordsRow from "./AgentRecordsRow";

const names: Record<string, string> = { local: "This Mac", studio: "Studio", old: "Old box" };
// One array, as the real store hands back the same snapshot until the list changes.
const servers = [{ id: "studio", status: "connected" }, { id: "old", status: "connected" }];
vi.mock("@/lib/servers", () => ({
  useServers: () => servers,
  serverName: (id: string) => names[id],
}));
vi.mock("@/lib/transport", () => ({ LOCAL: "local", invoke: vi.fn() }));

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const render = () => act(async () => root.render(<AgentRecordsRow />));
const toggle = () => host.querySelector<HTMLButtonElement>("#agent-records")!;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

it("tells a server too old to ask from one that failed to answer, and still sends that one a no", async () => {
  vi.mocked(invoke).mockImplementation(async (cmd, _, id) => {
    if (cmd === "set_agent_records_reading") return null;
    if (id === "old") throw new Error("unknown command: agent_records_reading");
    if (id === "studio") throw new Error("connection lost");
    return true;
  });
  await render();
  expect(host.textContent).toContain("Old box needs an update to ask.");
  expect(host.textContent).toContain("Couldn’t reach Studio.");
  expect(host.textContent).not.toContain("Studio needs an update");
  expect(toggle().getAttribute("aria-checked")).toBe("true");

  await act(async () => toggle().click());
  const writes = vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === "set_agent_records_reading");
  expect(writes).toEqual([
    ["set_agent_records_reading", { on: false }, "local"],
    ["set_agent_records_reading", { on: false }, "studio"],
  ]);
});

it("reads as off while any server that answered says no, and names it", async () => {
  vi.mocked(invoke).mockImplementation(async (_, __, id) => (id === "studio" ? null : true));
  await render();
  expect(toggle().getAttribute("aria-checked")).toBe("false");
  expect(host.textContent).toContain("Off on Studio.");
});
