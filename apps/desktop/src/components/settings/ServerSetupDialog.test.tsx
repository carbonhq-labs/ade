// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import ServerSetupDialog from "./ServerSetupDialog";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@/lib/transport", () => ({ invoke, listen: async () => () => {}, LOCAL: "local" }));
vi.mock("@/lib/servers", () => ({ useServers: () => [] }));
vi.mock("./AccountsSettings", () => ({ default: () => null }));
vi.mock("./CommandChip", () => ({ default: () => null }));

let root: ReturnType<typeof createRoot>;
const connect = vi.fn(async () => "machine");

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  invoke.mockReset();
  connect.mockClear();
  root = createRoot(document.createElement("div"));
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

async function show(os: string) {
  invoke.mockResolvedValue({ os, tools: [], gitCommand: null });
  await act(async () => {
    root.render(<ServerSetupDialog line="ssh box" name="Box" connect={connect} onClose={() => {}} />);
  });
}

it.each([
  ["Windows_NT", "Windows x64", "Choose installer…"],
  ["Linux", "Carbon isn't on Box", "Install"],
  ["Darwin", "macOS desktop", "Install"],
])("starts setup on %s and reconnects after checking the installation", async (os, guidance, action) => {
  await show(os);
  expect(document.body.textContent).toContain(guidance);
  const button = [...document.querySelectorAll("button")].find(b => b.textContent === action);
  expect(button).toBeDefined();
  await act(async () => button!.click());
  expect(invoke).toHaveBeenCalledWith("install_on_server", { line: "ssh box", picks: [] }, "local");
  expect(invoke.mock.calls.map(([command]) => command)).toEqual(["survey_server", "install_on_server", "survey_server"]);
  expect(connect).toHaveBeenCalledOnce();
});

it("keeps installation unavailable on other systems", async () => {
  await show("FreeBSD");
  expect(document.body.textContent).toContain("Box runs FreeBSD");
  expect([...document.querySelectorAll("button")].map(b => b.textContent)).toEqual(["Close"]);
});

it("offers a retry instead of installing when the desktop login is missing", async () => {
  const message = "Log in to the desktop on the remote Mac with this account, then try again.";
  invoke.mockRejectedValueOnce({ message });
  await show("Darwin");
  expect(document.body.textContent).toContain(message);
  const buttons = [...document.querySelectorAll("button")];
  expect(buttons.map(b => b.textContent)).toEqual(["Cancel", "Try again"]);
  await act(async () => buttons[1]!.click());
  expect(document.body.textContent).toContain("macOS desktop");
  expect(invoke.mock.calls.map(([command]) => command)).toEqual(["survey_server", "survey_server"]);
  expect(connect).not.toHaveBeenCalled();
});
