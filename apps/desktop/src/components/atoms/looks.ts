import { avatarSeed } from "@/lib/avatarSeed";

// The order assigns auto-generated seeds their model. Append new looks at the end.
export const ATOM_LOOKS = [
  "carbon", "pair", "elbow", "tripod", "tee", "compass",
  "spindle", "octa", "zigzag", "delta", "halo", "twin",
] as const;
export type AtomLook = typeof ATOM_LOOKS[number];

/** Existing UUIDs keep the original homepage model and their saved angle. */
export function atomLook(saved: string): AtomLook {
  if (saved.startsWith("auto-")) return ATOM_LOOKS[avatarSeed(saved) % ATOM_LOOKS.length];
  return ATOM_LOOKS.find((look) => look === saved.split("-")[0]) ?? "carbon";
}

export const ATOM_COLORS = {
  blue: "#286dff", teal: "#12b6a6", green: "#1abe70", yellow: "#e9ab18",
  orange: "#fb781b", red: "#fc344a", pink: "#e93b9e", violet: "#925cf4", gray: "#888888",
} as const;

export function atomColor(saved: string) {
  const [model, color] = saved.split("-");
  if (!ATOM_LOOKS.some(look => look === model)) return undefined;
  return (Object.keys(ATOM_COLORS) as (keyof typeof ATOM_COLORS)[]).find(key => key === color);
}
