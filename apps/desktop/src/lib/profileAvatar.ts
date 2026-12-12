import { avatarSeed } from "@/lib/avatarSeed";

/// The fills a photo-less profile avatar picks from, by name. The Settings
/// palette's own colours, so a profile reads as one of the app's tints.
const FILLS = ["red", "orange", "green", "teal", "blue", "purple", "pink"] as const;

/** Up to two initials: the first and last words' first letters, or one when asked. */
export function profileInitials(name: string, most: 1 | 2 = 2): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const first = (word: string | undefined) => (word ? Array.from(word)[0] ?? "" : "");
  const letters = most === 2 && words.length > 1 ? first(words[0]) + first(words.at(-1)) : first(words[0]);
  return letters.toLocaleUpperCase();
}

/** The fill a photo-less avatar draws on: the same name always gets the same one. */
export function profileColor(name: string): string {
  const fill = FILLS[avatarSeed(name.trim().toLocaleLowerCase()) % FILLS.length];
  // Darkened a touch so white initials stay legible on the lighter tints.
  return `color-mix(in srgb, var(--profile-${fill}) 86%, black)`;
}
