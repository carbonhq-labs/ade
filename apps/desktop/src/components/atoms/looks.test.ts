import { expect, it } from "vitest";
import { ATOM_LOOKS, atomColor, atomLook } from "./looks";
import { avatarSeed } from "@/lib/avatarSeed";

it("round-trips model and color without changing seeded or model-only avatars", () => {
  expect(atomLook("halo-teal")).toBe("halo");
  expect(atomColor("halo-teal")).toBe("teal");
  expect(atomLook("tripod")).toBe("tripod");
  expect(atomColor("tripod")).toBeUndefined();
  const seed = "auto-1ddc2c69-246f-4ddd-8cbc-fb32445e1c45";
  expect(atomLook(seed)).toBe(ATOM_LOOKS[avatarSeed(seed) % ATOM_LOOKS.length]);
  expect(atomColor(seed)).toBeUndefined();
});
