// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { AgentEvent } from "@/types/events";
import { ThreadWork } from "./ThreadWork";

vi.mock("../workspace/ThreadActivity", () => ({ ThreadActivity: () => null }));

it("reserves one of the seven live rows for the open block and keeps earlier work expandable", () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  const items = Array.from({ length: 9 }, (_, i) => ({ id: String(i) } as AgentEvent));
  const render = (live: boolean) => act(() => root.render(
    <ThreadWork key={String(live)} items={items} live={live} start={1000} end={live ? undefined : 4200}
      render={item => <div>{(item as AgentEvent).id}</div>}
      preview={live ? () => <div>Thinking</div> : undefined} />
  ));
  try {
    render(true);
    const tail = container.querySelector(".activity-tail")!;
    expect(tail.children).toHaveLength(7);
    expect(tail.firstElementChild?.textContent).toBe("3");
    expect(tail.lastElementChild?.textContent).toBe("Thinking");
    act(() => container.querySelector("button")!.click());
    expect(container.querySelector(".activity-history")?.children).toHaveLength(10);
    render(false);
    expect(container.textContent).toBe("Worked for 3s");
    act(() => container.querySelector("button")!.click());
    expect(container.querySelector(".activity-history")?.children).toHaveLength(9);
  } finally {
    act(() => root.unmount());
  }
});
