import { expect, it, vi } from "vitest";

import { listenForCanvasActivity, useCanvasActivity } from "@/lib/canvasActivity";
import { LOCAL, qualify } from "@/lib/transport";

const events = vi.hoisted(() => new EventTarget());

vi.mock("react", async (original) => ({
  ...await original<typeof import("react")>(),
  useSyncExternalStore: (_subscribe: unknown, snapshot: () => unknown) => snapshot(),
}));

vi.mock("@/lib/transport", async (original) => ({
  ...await original<typeof import("@/lib/transport")>(),
  listen: async (name: string, receive: (event: unknown) => void) => {
    const handler = (event: Event) => {
      if (event instanceof CustomEvent) receive(event.detail);
    };
    events.addEventListener(name, handler);
    return () => { events.removeEventListener(name, handler); };
  },
}));

it("keeps overlapping runs lit and scopes the hold to the exact design and server", async () => {
  vi.useFakeTimers();
  const stop = await listenForCanvasActivity();
  const checkout = { project: "/designs", folder: "Mobile", name: "Checkout" };
  const receipt = { ...checkout, name: "Receipt" };
  const remoteCheckout = { ...checkout, project: qualify(checkout.project, "remote") };
  const send = (payload: unknown, server = LOCAL) => {
    events.dispatchEvent(new CustomEvent("canvas_activity", { detail: { payload, server } }));
  };
  try {
    send({ kind: "started", run: 1, file: checkout });
    send({ kind: "started", run: 2, file: checkout });
    send({ kind: "started", run: 1, file: checkout }, "remote");
    send({ kind: "finished", run: 1 });
    vi.advanceTimersByTime(8_000);
    expect(useCanvasActivity(receipt)).toBe(false);
    expect(useCanvasActivity(checkout)).toBe(true);
    expect(useCanvasActivity(remoteCheckout)).toBe(true);

    send({ kind: "finished", run: 2 });
    vi.advanceTimersByTime(7_999);
    expect(useCanvasActivity(checkout)).toBe(true);
    vi.advanceTimersByTime(1);
    expect(useCanvasActivity(checkout)).toBe(false);
    expect(useCanvasActivity(remoteCheckout)).toBe(true);
  } finally {
    vi.runOnlyPendingTimers();
    stop();
    vi.useRealTimers();
  }
});
