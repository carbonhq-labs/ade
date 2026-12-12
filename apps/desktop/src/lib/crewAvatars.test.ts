import { describe, expect, it } from "vitest";

import { crewAvatar, crewAvatarState } from "@/lib/crewAvatars";
import { CREW_COLORS, CREW_SHAPES } from "@/lib/crewShapes";

describe("crew avatars", () => {
  it("names every shape once and draws each as one closed path", () => {
    expect(new Set(CREW_SHAPES.map((s) => s.id)).size).toBe(CREW_SHAPES.length);
    for (const { d } of CREW_SHAPES) {
      expect(d).toMatch(/^M[\d.\s-]+[CL].*Z$/);
      expect(d).not.toContain("NaN");
    }
  });

  it("keeps a session's character across releases", () => {
    // Pinned: a change here gives every existing crew session a new face.
    const { shape, color, seed } = crewAvatar("019ab23d-058b-7b06-a8ec-123456789abc");
    expect({ shape: shape.id, color, seed }).toMatchInlineSnapshot(`
      {
        "color": "#f0a033",
        "seed": 0.2745915800333023,
        "shape": "clover",
      }
    `);
  });

  it("spreads colours independently of shapes", () => {
    const pairs = new Set(Array.from({ length: 400 }, (_, i) => {
      const { shape, color } = crewAvatar(`session-${i}`);
      return `${shape.id}:${color}`;
    }));
    expect(pairs.size).toBeGreaterThan(CREW_SHAPES.length * CREW_COLORS.length * 0.6);
  });

  it("staggers motion with a seed in 0–1", () => {
    for (const id of ["a", "b", "019ab23d-058b-7b06-a8ec-123456789abc"]) {
      const { seed } = crewAvatar(id);
      expect(seed).toBeGreaterThanOrEqual(0);
      expect(seed).toBeLessThan(1);
    }
  });

  it("spins on an unread finish and sleeps once it is seen", () => {
    expect(crewAvatarState({ busy: false, asking: false, unread: true })).toBe("done");
    expect(crewAvatarState({ busy: true, asking: false, unread: true })).toBe("working");
    expect(crewAvatarState({ busy: false, asking: true, unread: true })).toBe("default");
  });

  it("lets a question win over work, and sleeps once done", () => {
    expect(crewAvatarState({ busy: true, asking: false })).toBe("working");
    expect(crewAvatarState({ busy: true, asking: true })).toBe("default");
    expect(crewAvatarState({ busy: false, asking: true })).toBe("default");
    expect(crewAvatarState({ busy: false, asking: false })).toBe("sleeping");
  });
});
