// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { useToday } from "@/hooks/useToday";
import { stampTime } from "@/lib/format";

/// Noon UTC on 6 Dec 2026: 12:00 PM in UTC, 1:00 PM in Paris, same day in both.
const NOON_UTC = new Date(Date.UTC(2026, 11, 6, 12, 0));
const zone = process.env.TZ;

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let renders = 0;

/// Draws a stamp the way an Atom chat does: formatted at render, kept fresh by the hook.
function Stamp({ ts }: { ts: string }) {
  useToday();
  renders += 1;
  return <span>{stampTime(ts, new Date(), "en-US")}</span>;
}

beforeEach(() => {
  process.env.TZ = "UTC";
  vi.useFakeTimers();
  vi.setSystemTime(NOON_UTC);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  root = createRoot(container);
  renders = 0;
});

afterEach(async () => {
  await act(() => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
  process.env.TZ = zone;
});

it("redraws when the time zone changes on the same day, once the window wakes", async () => {
  await act(() => root.render(<Stamp ts={NOON_UTC.toISOString()} />));
  expect(container.textContent).toBe("Today 12:00 PM");

  process.env.TZ = "Europe/Paris";
  await act(() => window.dispatchEvent(new Event("focus")));
  expect(container.textContent).toBe("Today 1:00 PM");
});

it("notices a zone change within a minute with the window still focused", async () => {
  await act(() => root.render(<Stamp ts={NOON_UTC.toISOString()} />));
  process.env.TZ = "Europe/Paris";
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(container.textContent).toBe("Today 1:00 PM");
});

it("moves Today to Yesterday at midnight without a reload", async () => {
  vi.setSystemTime(new Date(Date.UTC(2026, 11, 6, 23, 59, 30)));
  await act(() => root.render(<Stamp ts={NOON_UTC.toISOString()} />));
  expect(container.textContent).toBe("Today 12:00 PM");
  await act(() => vi.advanceTimersByTimeAsync(31_000));
  expect(container.textContent).toBe("Yesterday 12:00 PM");
});

it("renders nothing more when a check finds the clock unchanged", async () => {
  await act(() => root.render(<Stamp ts={NOON_UTC.toISOString()} />));
  const before = renders;
  await act(() => window.dispatchEvent(new Event("focus")));
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(renders).toBe(before);
});
