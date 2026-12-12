import { expect, it } from "vitest";

import { profileColor, profileInitials } from "@/lib/profileAvatar";
import { isOwnerActor, isOwnerMention } from "./owner";
import type { BoardOwner } from "./types";

const OWNER: BoardOwner = { handle: "ada", name: "Ada Okafor", avatar: null };

it("tells the owner's claims from their Atoms' and a guest's", () => {
  expect(isOwnerActor("local:user:ada", OWNER)).toBe(true);
  expect(isOwnerActor("local:user:ada+buildie", OWNER)).toBe(false);
  expect(isOwnerActor("local:user:guest-ada", OWNER)).toBe(false);
  expect(isOwnerActor("local:user:ada", undefined)).toBe(false);
});

it("matches the owner's mention by handle alone", () => {
  expect(isOwnerMention("@ada", OWNER)).toBe(true);
  expect(isOwnerMention("@Ada", OWNER)).toBe(true);
  expect(isOwnerMention("@ada/buildie", OWNER)).toBe(false);
  expect(isOwnerMention("@adam", OWNER)).toBe(false);
});

it("draws initials from the first and last words", () => {
  expect(profileInitials("Ada Okafor")).toBe("AO");
  expect(profileInitials("  ada  ")).toBe("A");
  expect(profileInitials("Ada Lin Okafor")).toBe("AO");
  expect(profileInitials("Ada Okafor", 1)).toBe("A");
  expect(profileInitials("élodie zola")).toBe("ÉZ");
  expect(profileInitials("")).toBe("");
});

it("derives one fill per name, whatever its case or spacing", () => {
  expect(profileColor("Ada Okafor")).toBe(profileColor(" ada okafor "));
  expect(profileColor("Ada Okafor")).toMatch(/^color-mix\(in srgb, var\(--profile-[a-z]+\) 86%, black\)$/);
  const fills = new Set(["Ada", "Bea", "Cy", "Dee", "Eve", "Flo", "Gus", "Hal"].map(profileColor));
  expect(fills.size).toBeGreaterThan(1);
});
