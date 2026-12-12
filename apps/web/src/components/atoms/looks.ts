// Copied from apps/desktop/src/components/atoms/looks.ts. Keep the order: the app assigns looks by it.
export const ATOM_LOOKS = [
  "carbon", "pair", "elbow", "tripod", "tee", "compass",
  "spindle", "octa", "zigzag", "delta", "halo", "twin",
] as const;
export type AtomLook = typeof ATOM_LOOKS[number];

export type AtomPresence = "idle" | "thinking" | "working" | "waiting" | "blocked" | "done";

export const ATOM_COLORS = {
  blue: "#286dff", teal: "#12b6a6", green: "#1abe70", yellow: "#e9ab18",
  orange: "#fb781b", red: "#fc344a", pink: "#e93b9e", violet: "#925cf4", gray: "#888888",
} as const;
