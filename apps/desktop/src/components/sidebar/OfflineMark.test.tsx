// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import OfflineMark from "@/components/sidebar/OfflineMark";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { Offline } from "@/lib/wake";

const FAILED: Offline = {
  note: "wake failed",
  reason: "The wake command for boat, `boat resume bx_1`, exited with code 3:\n  error: no sandbox bx_1",
};

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const draw = (offline: Offline, focusable: boolean) =>
  act(async () => root.render(<TooltipProvider><OfflineMark offline={offline} focusable={focusable} /></TooltipProvider>));
const mark = () => host.querySelector("span")!;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("gives a failed wake a tab stop that names its reason", async () => {
  await draw(FAILED, true);
  expect(mark().tabIndex).toBe(0);
  expect(mark().getAttribute("aria-label")).toBe(`wake failed: ${FAILED.reason}`);
});

it("opens the reason in a tooltip on focus", async () => {
  await draw(FAILED, true);
  await act(async () => mark().focus());
  expect(document.body.textContent).toContain("exited with code 3");
});

it("takes no tab stop inside a button", async () => {
  await draw(FAILED, false);
  expect(mark().hasAttribute("tabindex")).toBe(false);
  expect(mark().textContent).toBe("wake failed");
});

it("draws a plain note when there is no reason", async () => {
  await draw({ note: "wakes on start", reason: null }, true);
  expect(mark().hasAttribute("tabindex")).toBe(false);
  expect(mark().textContent).toBe("wakes on start");
});
