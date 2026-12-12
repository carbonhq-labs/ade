import { describe, expect, it, vi } from "vitest";

import { askClaimed } from "@/lib/askClaims";
import { planOf, setPlan } from "@/lib/plan";
import { answerBoardAsk, loadBoardPlan, PENDING, saveBoardPlan, type BoardAnswered } from "./asks";
import type { BoardAsk } from "./types";

const ask = (requestId: string, over: Partial<BoardAsk> = {}): BoardAsk => ({
  kind: "permission",
  sessionId: "task-1",
  requestId,
  ask: {},
  status: { state: "open" },
  ...over,
});

describe("answerBoardAsk", () => {
  it("keeps the claim once the session took the answer", async () => {
    const onError = vi.fn();
    const sent = await answerBoardAsk("7", ask("r1"), { optionId: "once" }, onError, async () => ({ outcome: "sent" }));
    expect(sent).toBe(true);
    expect(onError).not.toHaveBeenCalled();
    expect(askClaimed("task-1", "r1")).toBe(true);
  });

  it("gives the claim back while another answer is on its way, so a retry goes through", async () => {
    const onError = vi.fn();
    const replies: BoardAnswered[] = [{ outcome: "pending" }, { outcome: "sent" }];
    const call = vi.fn(async () => replies.shift()!);
    expect(await answerBoardAsk("8", ask("r2"), { optionId: "once" }, onError, call)).toBe(false);
    expect(onError).toHaveBeenCalledWith(new Error(PENDING));
    expect(askClaimed("task-1", "r2")).toBe(false);

    // The other answer failed and the card opened again: this one is sent.
    expect(await answerBoardAsk("8", ask("r2"), { optionId: "once" }, onError, call)).toBe(true);
    expect(call).toHaveBeenCalledTimes(2);
    expect(askClaimed("task-1", "r2")).toBe(true);
  });

  it("gives the claim back after a real failure", async () => {
    const onError = vi.fn();
    const failed = await answerBoardAsk("9", ask("r3"), { optionId: "once" }, onError, async () => { throw new Error("the session is busy"); });
    expect(failed).toBe(false);
    expect(askClaimed("task-1", "r3")).toBe(false);
  });
});

describe("saveBoardPlan", () => {
  it("keeps a plan under a task no chat has opened", () => {
    const plan = "1. Add the table\n2. Migrate";
    expect(planOf("task-never-opened")).toBeNull();
    saveBoardPlan(ask("p1", { kind: "plan", sessionId: "task-never-opened", ask: { toolName: "ExitPlanMode", input: { plan } } }));
    expect(planOf("task-never-opened")).toBe(plan);
  });

  it("ignores a card that isn't a plan", () => {
    saveBoardPlan(ask("p2", { sessionId: "task-plain", ask: { toolName: "Bash", input: { plan: "not a plan" } } }));
    expect(planOf("task-plain")).toBeNull();
  });
});

describe("loadBoardPlan", () => {
  it("keeps a plan approved on Board for a task whose card never drew in Carbon", async () => {
    const call = vi.fn(async () => "1. Add the table");
    expect(await loadBoardPlan("task-board", call)).toBe("1. Add the table");
    expect(call).toHaveBeenCalledWith("board_ask_plan", { sessionId: "task-board" });
    expect(planOf("task-board")).toBe("1. Add the table");
  });

  it("keeps a plan the session saved while the lookup was out", async () => {
    let deliver!: (plan: string) => void;
    const loading = loadBoardPlan("task-late", () => new Promise((resolve) => { deliver = resolve; }));
    setPlan("task-late", "2. Newer plan");
    deliver("1. Older plan on Board");
    expect(await loading).toBe(null);
    expect(planOf("task-late")).toBe("2. Newer plan");
  });

  it("keeps a plan the session saved before the lookup", async () => {
    setPlan("task-held", "2. Newer plan");
    expect(await loadBoardPlan("task-held", async () => "1. Older plan on Board")).toBe(null);
    expect(planOf("task-held")).toBe("2. Newer plan");
  });

  it("leaves things as they are when the server has none or can't say", async () => {
    expect(await loadBoardPlan("task-none", async () => null)).toBe(null);
    expect(await loadBoardPlan("task-old", async () => { throw new Error("unknown command board_ask_plan"); })).toBe(null);
    expect(planOf("task-none")).toBe(null);
    expect(planOf("task-old")).toBe(null);
  });
});
