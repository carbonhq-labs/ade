import { useEffect, useRef } from "react";

import { readLocalStorage } from "@/hooks/useLocalStorage";
import { invoke, LOCAL } from "@/lib/transport";

import { legacyFavorites } from "./atomOrder";
import type { AtomInventory } from "./types";

/// Where builds before #311 kept favorites, one list per device.
const LEGACY_KEY = "carbon.atoms.favorites";

/// Hands this device's old local favorites to the server once, then forgets
/// them. The server adds them after its own, so a second Mac's import merges
/// with the first rather than replacing it. Kept on failure, to try again at
/// the next start.
export function useLegacyFavorites(inventory: AtomInventory | null) {
  const done = useRef(false);
  useEffect(() => {
    if (done.current || !inventory) return;
    done.current = true;
    const local = readLocalStorage<unknown>(LEGACY_KEY, null);
    if (!Array.isArray(local)) return;
    const ids = legacyFavorites(inventory.atoms, local.filter((id): id is string => typeof id === "string"));
    void (ids.length ? invoke("atom_import_favorites", { ids }, LOCAL) : Promise.resolve())
      .then(() => localStorage.removeItem(LEGACY_KEY))
      .catch(() => (done.current = false));
  }, [inventory]);
}
