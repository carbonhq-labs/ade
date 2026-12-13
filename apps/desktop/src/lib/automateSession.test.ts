import { describe, expect, it } from "vitest";

import { automationFromSession, automationStance } from "./automateSession";
import type { SessionIndexItem } from "@/types/events";

describe("automationStance", () => {
  it("turns asking into Auto, since nobody answers an unattended card", () => {
    expect(automationStance("claude_code", "manual")).toBe("auto");
    expect(automationStance("codex", "manual")).toBe("auto");
  });

  it("keeps a stance the editor offers", () => {
    expect(automationStance("claude_code", "plan")).toBe("plan");
    expect(automationStance("claude_code", "bypassPermissions")).toBe("bypassPermissions");
  });

  it("takes Auto for a mode the editor has no row for", () => {
    expect(automationStance("claude_code", "dontAsk")).toBe("auto");
  });

  it("keeps asking where the agent has no Auto", () => {
    expect(automationStance("pi", "manual")).toBe("manual");
  });
});

describe("automationFromSession", () => {
  const item = {
    sessionId: "s1",
    harness: "claude_code",
    title: "Check the nightly build",
    model: "opus",
    effort: "high",
    permissionMode: "manual",
  } as unknown as SessionIndexItem;

  it("carries project, agent, model, effort and an unattended stance", () => {
    expect(automationFromSession(item, "/work/app")).toEqual({
      name: "Check the nightly build",
      project: "/work/app",
      harness: "claude_code",
      model: "opus",
      effort: "high",
      stance: "auto",
    });
  });

  it("drops effort with the agent's default model", () => {
    const spec = automationFromSession({ ...item, model: "" } as SessionIndexItem, "/work/app");
    expect(spec.model).toBe("");
    expect(spec.effort).toBeNull();
  });
});
