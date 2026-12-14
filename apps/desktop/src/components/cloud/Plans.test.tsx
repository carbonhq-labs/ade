// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import Plans from "./Plans";

it("shows each plan’s available machines and weighted hours on focus and selects its catalog id", async ({ onTestFinished }) => {
  const catalog = {
    local: false, demo: true, providers: [], agents: {},
    plans: [
      { id: "plus", name: "Carbon Plus", dollars: 20, minutes: 30_000 },
      { id: "pro", name: "Carbon Pro", dollars: 100, minutes: 150_000 },
      { id: "max", name: "Carbon Max", dollars: 200, minutes: 300_000 },
    ],
    sizes: [
      { id: "xlarge", cpu: 8, ram: 32, weight: 12, plan: "pro" },
      { id: "large", cpu: 4, ram: 16, weight: 4, plan: "plus" },
      { id: "xxlarge", cpu: 16, ram: 64, weight: 24, plan: "max", available: false },
    ],
  };
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  onTestFinished(async () => {
    await act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });
  const choose = vi.fn();
  await act(async () => root.render(<Plans catalog={catalog} choose={choose} />));
  for (const plan of catalog.plans) {
    await act(async () => host.querySelector<HTMLButtonElement>(`[aria-label="${plan.name} machine hours"]`)!.focus());
    const tooltip = document.querySelector('[role="tooltip"]')!;
    const rows = [...tooltip.querySelectorAll("tbody tr")].map(row => [...row.querySelectorAll("td")].map(cell => cell.textContent));
    if (plan.id === "plus") expect(rows).toEqual([["4 CPU / 16 GB", "4", "125 h"]]);
    else {
      expect(rows).toHaveLength(2);
      expect(rows[1]).toEqual(["8 CPU / 32 GB", "12", plan.id === "pro" ? "208.3 h" : "416.7 h"]);
    }
    const button = [...host.querySelectorAll("button")].find(b => b.textContent === "Get " + plan.name)!;
    await act(async () => button.click());
    expect(choose).toHaveBeenLastCalledWith(plan.id);
  }
});
