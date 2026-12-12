import { readLocalStorage } from "@/hooks/useLocalStorage";
import { soundsOn } from "@/lib/soundPref";
import { IS_MAC, IS_WINDOWS_DESKTOP } from "@/lib/platform";
import { invoke } from "@/lib/transport";

export const HAS_ISLAND = IS_MAC || (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window);

/// The modifier tapped alone to open Carbon Island, and again to dictate.
export type IslandKey = "control" | "option" | "command";

export const ISLAND_KEYS: { value: IslandKey; label: string }[] = [
  { value: "control", label: IS_MAC ? "⌃ Control" : IS_WINDOWS_DESKTOP ? "Ctrl" : "Control" },
  { value: "option", label: IS_MAC ? "⌥ Option" : "Alt" },
  { value: "command", label: IS_MAC ? "⌘ Command" : IS_WINDOWS_DESKTOP ? "Windows" : "Super" },
];

export const ISLAND_KEY = "ade.islandKey";
export const ISLAND_ENABLED = "ade.islandEnabled";

const enabled = () => readLocalStorage<boolean>(ISLAND_ENABLED, true);

let soundWrite = Promise.resolve();

/// Write in toggle order so a slower defaults write cannot restore an older choice.
export function applyIslandNotificationSound(on = soundsOn()): Promise<void> {
  if (!HAS_ISLAND) return Promise.resolve();
  soundWrite = soundWrite
    .then(() => invoke<void>("set_island_pref", { name: "island.notificationSound", value: on ? "on" : "off" }))
    .catch((err) => console.warn("[island]", err));
  return soundWrite;
}

/// Hands the key to the island and starts or stops it to match the switch. Every
/// launch does this, which is what starts the island at all; failures are logged,
/// since an island that will not start must not take the app down with it. A pick
/// just made is passed in, since storage is written inside a state updater
/// React may not have run yet.
export async function applyIsland(pick: { on?: boolean; key?: IslandKey } = {}) {
  if (!HAS_ISLAND) return;
  const on = pick.on ?? enabled();
  const key = on ? (pick.key ?? readLocalStorage<IslandKey>(ISLAND_KEY, "control")) : "off";
  try {
    await invoke("configure_island", { key });
  } catch (err) {
    console.warn("[island]", err);
  }
}

/// Whether Carbon Island is up to take permission and question cards: asked of the
/// process, since the switch says nothing about an island the reader quit. A
/// failed ask reads as no island, so the banner is the one lost to doubt never.
export async function islandOn(): Promise<boolean> {
  if (!HAS_ISLAND || !enabled()) return false;
  return invoke<boolean>("island_running").catch(() => false);
}
