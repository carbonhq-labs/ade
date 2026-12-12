import { describe, expect, it } from "vitest";

import { atomChildAsks } from "@/lib/atomAsks";
import { planOf, savePlans } from "@/lib/plan";
import type { AgentEvent, AgentEventPayload, SessionIndexItem } from "@/types/events";

const item = (sessionId: string, parentSessionId: string | null) =>
  ({ sessionId, parentSessionId, title: `Task ${sessionId}`, archived: false }) as SessionIndexItem;
const event = (sessionId: string, seq: number, payload: AgentEventPayload) =>
  ({ id: `${sessionId}-${seq}`, sessionId, harness: "grok", seq, payload }) as AgentEvent;

const PLAN = "# Plan\n\n1. Rename the helper\n2. Update its callers";

describe("savePlans", () => {
  it("keeps a child's plan after it is approved from the Atom, with the child never opened", () => {
    const items = [item("atom", null), item("planner", "atom")];
    const ask = event("planner", 0, {
      type: "permission_requested",
      requestId: "plan-1",
      toolName: "exit_plan_mode",
      input: { plan: PLAN },
      options: [],
    } as unknown as AgentEventPayload);
    const log = [ask];

    // The Atom's chat draws the card: this is what Chat saves while it shows.
    const shown = atomChildAsks("atom", items, { planner: [{ requestId: "plan-1" }] }, () => log);
    expect(shown).toHaveLength(1);
    savePlans(shown);

    // Approved from the Atom: the decision retires the ask and the live set
    // drops it, so no card, and so no plan text, is left anywhere.
    log.push(event("planner", 1, { type: "permission_decided", requestId: "plan-1" } as AgentEventPayload));
    expect(atomChildAsks("atom", items, { planner: [] }, () => log)).toEqual([]);

    expect(planOf("planner")).toBe(PLAN);
    expect(planOf("atom")).toBeNull();
  });

  it("files a session's own plan under that session and skips other cards", () => {
    savePlans([
      { sessionId: "own", ask: { type: "permission_requested", toolName: "ExitPlanMode", input: { plan: "own plan" } } },
      { sessionId: "bash", ask: { type: "permission_requested", toolName: "Bash", input: { plan: "not a plan" } } },
      { sessionId: "q", ask: { type: "questions_asked", questions: [] } },
    ] as unknown as Parameters<typeof savePlans>[0]);
    expect(planOf("own")).toBe("own plan");
    expect(planOf("bash")).toBeNull();
    expect(planOf("q")).toBeNull();
  });
});
