import { describe, expect, it } from "vitest";

import {
  applyChannelMove,
  ChannelMoveRefused,
  changesChannelOrder,
  channelMoveAnnouncement,
  sendChannelMove,
  stepChannelMove,
} from "./channelOrder";

/// `a b @x ~z` is channels a and b, an Atom's channel x and an archived z.
const board = (spec: string) =>
  spec.split(" ").map((s) => ({
    path: s.replace(/^[@~]/, ""),
    atomId: s.startsWith("@") ? s.slice(1) : undefined,
    archived: s.startsWith("~") ? { at: "", purgeAt: "" } : undefined,
  }));
const paths = (channels: readonly { path: string }[]) => channels.map((c) => c.path).join(" ");

describe("applyChannelMove", () => {
  it("lands just before the anchor, up or down", () => {
    expect(paths(applyChannelMove(board("a b c d"), { path: "d", before: "b" }))).toBe("a d b c");
    expect(paths(applyChannelMove(board("a b c d"), { path: "a", before: "d" }))).toBe("b c a d");
  });

  it("puts a channel last when the anchor is null, gone, archived or an Atom's", () => {
    for (const before of [null, "gone", "z", "x"])
      expect(paths(applyChannelMove(board("a b c @x ~z"), { path: "a", before }))).toBe("b c a x z");
  });

  it("leaves Atom and archived channels where they are, and never moves one", () => {
    const s = board("a ~z b @x c");
    expect(paths(applyChannelMove(s, { path: "c", before: "a" }))).toBe("c a z b x");
    expect(applyChannelMove(s, { path: "x", before: "a" })).toBe(s);
    expect(applyChannelMove(s, { path: "z", before: null })).toBe(s);
    expect(applyChannelMove(s, { path: "nope", before: null })).toBe(s);
  });
});

describe("changesChannelOrder", () => {
  it("is false for a drop in front of the channel already after it", () => {
    const s = board("a b c @x");
    expect(changesChannelOrder(s, { path: "b", before: "c" })).toBe(false);
    expect(changesChannelOrder(s, { path: "c", before: null })).toBe(false);
    expect(changesChannelOrder(s, { path: "c", before: "a" })).toBe(true);
  });
});

describe("stepChannelMove", () => {
  const s = board("a @x b c");
  it("steps among the sidebar's channels and stops at the ends", () => {
    expect(stepChannelMove(s, "b", -1)).toEqual({ path: "b", before: "a" });
    expect(stepChannelMove(s, "a", 1)).toEqual({ path: "a", before: "c" });
    expect(stepChannelMove(s, "b", 1)).toEqual({ path: "b", before: null });
    expect(stepChannelMove(s, "a", -1)).toBeNull();
    expect(stepChannelMove(s, "c", 1)).toBeNull();
    expect(stepChannelMove(s, "x", 1)).toBeNull();
    expect(paths(applyChannelMove(s, stepChannelMove(s, "a", 1)!))).toBe("x b a c");
  });
});

describe("channelMoveAnnouncement", () => {
  it("names the place among the sidebar's channels", () => {
    expect(channelMoveAnnouncement(board("a @x b c"), "b")).toBe("b moved to position 2 of 3 in Channels.");
    expect(channelMoveAnnouncement(board("a"), "gone")).toBe("");
  });
});

describe("sendChannelMove", () => {
  it("announces where the channel landed", async () => {
    const sent: unknown[] = [];
    const result = await sendChannelMove(board("a b c"), { path: "c", before: "a" }, async (m) => { sent.push(m); });
    expect(sent).toEqual([{ path: "c", before: "a" }]);
    expect(result).toEqual({ ok: true, message: "c moved to position 1 of 3 in Channels." });
  });

  it("passes the server's reason on", async () => {
    const result = await sendChannelMove(board("a b"), { path: "b", before: "a" }, async () => {
      throw new Error("An Atom cannot reorder channels.");
    });
    expect(result).toEqual({ ok: false, message: "Could not move b. An Atom cannot reorder channels." });
  });

  it("says where the channel is after a refusal that carries the order drawn", async () => {
    const result = await sendChannelMove(board("a b c"), { path: "a", before: null }, async () => {
      throw new ChannelMoveRefused(new Error("Move refused."), board("b @x a c"));
    });
    expect(result).toEqual({ ok: false, message: "Could not move a. Move refused. a is at position 2 of 3 in Channels." });
  });
});
