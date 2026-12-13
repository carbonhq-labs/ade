// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { ServerInfo } from "@/types/events";

import { CHECK_MS } from "@/lib/wake";

import ServerOfflineNotice from "./ServerOfflineNotice";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn(async () => undefined) }));
vi.mock("@/lib/transport", async (original) => ({
  ...(await original<typeof import("@/lib/transport")>()),
  invoke,
}));

const FAILED = "The wake command for boat, `boat resume bx_1`, exited with code 2:\nerror: no sandbox bx_1";
const boat = (over: Partial<ServerInfo> = {}): ServerInfo => ({
  id: "s1",
  name: "boat",
  named: true,
  url: "ws://127.0.0.1:7318",
  ssh: null,
  on: true,
  status: "disconnected",
  stage: null,
  error: null,
  fix: null,
  release: null,
  beta: false,
  latest: null,
  restarting: false,
  wake: "boat resume bx_1",
  ...over,
});

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const button = () => host.querySelector("button");

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  invoke.mockClear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const show = (server: ServerInfo) => act(async () => root.render(<ServerOfflineNotice server={server} />));

it("calls the button Reconnect after a failed wake and says how to wake again", async () => {
  await show(boat({ error: FAILED }));
  expect(button()!.textContent).toBe("Reconnect");
  expect(host.textContent).toContain("error: no sandbox bx_1");
  const retry = document.getElementById(button()!.getAttribute("aria-describedby")!);
  expect(retry!.textContent).toBe(
    "Reconnect only checks whether boat answers. Start a new session on it to run its wake command again.",
  );
  await act(async () => button()!.click());
  expect(invoke).toHaveBeenCalledWith("set_server_on", { id: "s1", on: true }, expect.anything());
});

it("keeps Try again for a dropped connection", async () => {
  await show(boat({ error: "Connection refused" }));
  expect(button()!.textContent).toBe("Try again");
  expect(button()!.hasAttribute("aria-describedby")).toBe(false);
});

it("offers Turn on for a machine turned off", async () => {
  await show(boat({ on: false }));
  expect(button()!.textContent).toBe("Turn on");
});

it("shows Reconnect checking until the attempt settles", async () => {
  vi.useFakeTimers();
  try {
    await show(boat({ error: FAILED }));
    await act(async () => button()!.click());
    expect(invoke).toHaveBeenCalledWith("set_server_on", { id: "s1", on: true }, expect.anything());
    // The server keeps the failure on the row while it reconnects.
    await show(boat({ error: FAILED }));
    expect(host.textContent).toContain("Checking boat…");
    expect(button()).toBeNull();
    await act(async () => vi.advanceTimersByTime(CHECK_MS));
    expect(host.textContent).toContain("boat is offline · still not answering");
    expect(button()!.textContent).toBe("Reconnect");
  } finally {
    vi.useRealTimers();
  }
});

it("does not check after Try again on a plain connection error", async () => {
  await show(boat({ error: "Connection refused" }));
  await act(async () => button()!.click());
  expect(host.textContent).not.toContain("Checking");
});

it("resumes an existing Cloud machine only on explicit request", async () => {
  await act(async () => root.render(<ServerOfflineNotice server={boat({ id: "cloud-123", name: "Cloud", wake: null })} />));
  expect(button()?.textContent).toBe("Resume Cloud");
  expect(invoke).not.toHaveBeenCalled();
  await act(async () => button()!.click());
  expect(invoke).toHaveBeenCalledWith("wake_server", { server: "cloud-123" }, "local");
});
