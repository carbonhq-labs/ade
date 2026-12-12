import { describe, expect, it } from "vitest";

import { atomPresence, channelAccess, isAtomSession, rosterPresence } from "./types";

const id = "01a2485b-e7bc-7623-9b50-40e739b2304f";

describe("isAtomSession", () => {
  it("knows This Mac's Atoms by their root", () => {
    expect(isAtomSession({ projectPath: `/Users/a/.carbon/atoms/${id}` }, "/Users/a/.carbon/atoms")).toBe(true);
  });

  it("knows another server's Atoms by their folder's shape", () => {
    expect(isAtomSession({ projectPath: `/home/b/.carbon/atoms/${id}` }, "/Users/a/.carbon/atoms")).toBe(true);
  });

  it("leaves an ordinary project alone", () => {
    expect(isAtomSession({ projectPath: "/Users/a/code/atoms" }, "/Users/a/.carbon/atoms")).toBe(false);
    expect(isAtomSession({ projectPath: "/Users/a/code/atoms/not-an-id" }, null)).toBe(false);
  });
});

describe("atomPresence", () => {
  const running = [{ waiting: false, running: true }];
  const asking = [{ waiting: true, running: true }];

  it("prioritizes an open question on either chat", () => {
    expect(atomPresence("in_progress", true, true, running)).toBe("blocked");
    expect(atomPresence("completed", false, false, asking)).toBe("blocked");
  });

  it("follows the Atom's turn before its delegated work", () => {
    expect(atomPresence("in_progress", true, false, running)).toBe("thinking");
    expect(atomPresence("in_progress", false, false, running)).toBe("working");
    expect(atomPresence("idle", false, false, running)).toBe("waiting");
  });

  it("drops a stale thinking signal once the turn settles", () => {
    expect(atomPresence("completed", true, false, [])).toBe("done");
    expect(atomPresence("idle", true, false, [])).toBe("idle");
  });
});

describe("rosterPresence", () => {
  it("uses the highest-priority live state regardless of roster order", () => {
    expect(rosterPresence(["done", "thinking", "blocked", "working"])).toBe("blocked");
    expect(rosterPresence(["idle", "thinking", "working"])).toBe("working");
    expect(rosterPresence(["waiting", "thinking"])).toBe("thinking");
    expect(rosterPresence(["done", "waiting"])).toBe("waiting");
    expect(rosterPresence(["idle", "done"])).toBe("done");
    expect(rosterPresence([])).toBe("idle");
  });
});

describe("channelAccess", () => {
  it("reads private only when the board said nobody else", () => {
    expect(channelAccess({ others: [] })).toEqual({ state: "private" });
  });

  it("names who else reads it", () => {
    expect(channelAccess({ others: ["Grace"] })).toEqual({ state: "shared", others: ["Grace"] });
  });

  it("never claims private when the board gave no answer", () => {
    expect(channelAccess({ others: null })).toEqual({ state: "unknown" });
    expect(channelAccess({})).toEqual({ state: "unknown" });
  });
});
