import { readLocalStorage } from "@/hooks/useLocalStorage";

/// Settings → Personalization's Sounds switch for the window and Island notification chimes.
///
/// Its own module so `tick.ts` can read it without importing `sound.ts`, whose
/// load builds `Audio` elements a test environment does not have.
export const SOUNDS_KEY = "ade.sounds";

/// Read on every play rather than cached, so the switch needs no subscribers.
export function soundsOn() {
  return readLocalStorage(SOUNDS_KEY, true);
}
