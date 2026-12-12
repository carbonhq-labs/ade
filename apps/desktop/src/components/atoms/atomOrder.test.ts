import { describe, expect, it } from "vitest";

import { applyMove, changesOrder, favoriteMove, FAVORITES_MAX, legacyFavorites, moveAnnouncement, stepMove, toggleFavorite } from "./atomOrder";

const roster = (spec: string) =>
  spec.split(" ").map((s) => ({ id: s.replace("*", ""), name: s.replace("*", "").toUpperCase(), favorite: s.endsWith("*") }));
const sides = (atoms: readonly { id: string; favorite: boolean }[]) =>
  [atoms.filter((a) => a.favorite).map((a) => a.id).join(""), atoms.filter((a) => !a.favorite).map((a) => a.id).join("")];

describe("applyMove", () => {
  it("matches the server's place, within and across sides", () => {
    let s = roster("a* b* c d e");
    s = [...applyMove(s, { id: "e", favorite: false, before: "c" })];
    expect(sides(s)).toEqual(["ab", "ecd"]);
    s = [...applyMove(s, { id: "c", favorite: true, before: "b" })];
    expect(sides(s)).toEqual(["acb", "ed"]);
    s = [...applyMove(s, { id: "a", favorite: false, before: null })];
    expect(sides(s)).toEqual(["cb", "eda"]);
  });

  it("treats an anchor on the other side as last", () => {
    expect(sides(applyMove(roster("a* b c"), { id: "b", favorite: false, before: "a" }))).toEqual(["a", "cb"]);
  });

  it("refuses a 25th favorite and still reorders a full grid", () => {
    const full = [...Array.from({ length: FAVORITES_MAX }, (_, i) => ({ id: `f${i}`, favorite: true })), { id: "n", favorite: false }];
    expect(applyMove(full, { id: "n", favorite: true, before: null })).toBe(full);
    expect(applyMove(full, { id: "f3", favorite: true, before: "f0" })[0].id).toBe("f3");
  });
});

describe("changesOrder", () => {
  it("is false for a drop in front of the Atom already after it", () => {
    const s = roster("a b c");
    expect(changesOrder(s, { id: "b", favorite: false, before: "c" })).toBe(false);
    expect(changesOrder(s, { id: "c", favorite: false, before: null })).toBe(false);
    expect(changesOrder(s, { id: "c", favorite: false, before: "a" })).toBe(true);
    expect(changesOrder(s, { id: "c", favorite: true, before: null })).toBe(true);
  });
});

describe("stepMove", () => {
  const s = roster("a* b* c d e");
  it("steps within the Atom's side and stops at its ends", () => {
    expect(stepMove(s, "d", -1)).toEqual({ id: "d", favorite: false, before: "c" });
    expect(stepMove(s, "c", 1)).toEqual({ id: "c", favorite: false, before: "e" });
    expect(stepMove(s, "d", 1)).toEqual({ id: "d", favorite: false, before: null });
    expect(stepMove(s, "c", -1)).toBeNull();
    expect(stepMove(s, "b", 1)).toBeNull();
    expect(sides(applyMove(s, stepMove(s, "a", 1)!))).toEqual(["ba", "cde"]);
  });
});

describe("favoriteMove", () => {
  it("adds last in the grid and removes first in the list", () => {
    const s = roster("a* b c");
    expect(sides(applyMove(s, favoriteMove(s, "c", true)))).toEqual(["ac", "b"]);
    expect(sides(applyMove(s, favoriteMove(s, "a", false)))).toEqual(["", "abc"]);
  });
});

describe("legacyFavorites", () => {
  it("keeps the inventory's order and drops unknown ids", () => {
    expect(legacyFavorites(roster("a b c d"), ["d", "gone", "b"])).toEqual(["b", "d"]);
  });
});

describe("moveAnnouncement", () => {
  it("names the side and the place", () => {
    const s = roster("a* b c");
    expect(moveAnnouncement(s, "c", false)).toBe("C moved to position 2 of 2 in the list.");
    expect(moveAnnouncement(s, "a", false)).toBe("A added to favorites, position 1 of 1.");
    expect(moveAnnouncement(s, "b", true)).toBe("B removed from favorites, position 1 of 2 in the list.");
  });
});

describe("sendMove", () => {
  const named = (spec: string) => roster(spec);
  it("announces where an add or a remove landed", async () => {
    const s = named("a* b c");
    expect(await toggleFavorite(s, s[1], async () => {})).toEqual({ ok: true, message: "B added to favorites, position 2 of 2." });
    expect(await toggleFavorite(s, s[0], async () => {})).toEqual({ ok: true, message: "A removed from favorites, position 1 of 3 in the list." });
  });

  it("reads a cap the server hit first as the same refusal", async () => {
    const s = named("a* b");
    const result = await toggleFavorite(s, s[1], async () => { throw new Error("Favorites are full (24)."); });
    expect(result).toEqual({ ok: false, message: "Favorites are full (24). B stays in the list." });
  });

  it("passes any other failure through", async () => {
    const s = named("a* b");
    expect(await toggleFavorite(s, s[1], async () => { throw new Error("disk full"); })).toEqual({ ok: false, message: "disk full" });
  });

  it("refuses a full grid without sending", async () => {
    const full = [...Array.from({ length: FAVORITES_MAX }, (_, i) => ({ id: `f${i}`, name: `F${i}`, favorite: true })), { id: "n", name: "N", favorite: false }];
    let sent = false;
    expect(await toggleFavorite(full, full[FAVORITES_MAX], async () => { sent = true; })).toEqual({ ok: false, message: "Favorites are full (24). N stays in the list." });
    expect(sent).toBe(false);
  });
});
