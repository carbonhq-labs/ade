import { useMemo, useSyncExternalStore } from "react";

import { readLocalStorage, writeLocalStorage } from "@/hooks/useLocalStorage";
import { isAcp, setAcpAgentEnabled, useAcpAgents } from "@/lib/acpAgents";
import { channel } from "@/lib/channel";
import { LOCAL, type ServerId } from "@/lib/transport";
import { HARNESS_ORDER } from "@/lib/model";
import type { Harness } from "@/types/events";
import { supportsAgent } from "@/lib/agentPlatform";

/// Stores the agents turned *off*, so an agent a later build adds starts on.
/// ACP agents are the other way round — opt in, held in Rust — since the
/// registry lists dozens nobody asked for.
const KEY = "ade.disabledAgents";

/// A module store rather than `useLocalStorage`: Settings writes it while the
/// composer's picker and `App`'s chord read it, and per-hook copies would only
/// agree after a reload.
const changed = channel<void>();

let enabled: Harness[] = read();

function read(): Harness[] {
  const off = readLocalStorage<Harness[]>(KEY, []);
  const on = HARNESS_ORDER.filter((h) => !off.includes(h));
  // Every agent off leaves the composer nothing to start a session in.
  return on.length ? on : HARNESS_ORDER;
}

/// Turns one agent on or off in the composer's picker. Refuses to turn off the
/// last native one standing.
export function setAgentEnabled(harness: Harness, on: boolean, server: ServerId = LOCAL) {
  if (isAcp(harness)) {
    void setAcpAgentEnabled(harness, on, server);
    return;
  }
  const current = enabled.some((h) => supportsAgent(h, server)) ? enabled : HARNESS_ORDER;
  const next = on
    ? HARNESS_ORDER.filter((h) => h === harness || current.includes(h))
    : current.filter((h) => h !== harness);
  if (!next.some((h) => supportsAgent(h, server))) return;
  enabled = next;
  writeLocalStorage(KEY, HARNESS_ORDER.filter((h) => !next.includes(h)));
  changed.emit();
}

export function useEnabledNativeAgents(): Harness[] {
  return useSyncExternalStore(changed.subscribe, () => enabled, () => enabled);
}

/// The agents the picker offers and ⌘⇧A steps through, in picker order —
/// native ones first, then the ACP agents the reader turned on on `server`.
/// Sessions already running on a disabled agent are untouched.
export function useEnabledAgents(server: ServerId = LOCAL): Harness[] {
  const native = useEnabledNativeAgents();
  const acp = useAcpAgents(server);
  return useMemo(
    () => {
      const offered = native.filter((h) => supportsAgent(h, server));
      const available = offered.length ? offered : HARNESS_ORDER.filter((h) => supportsAgent(h, server));
      return [...available, ...acp.filter((a) => a.enabled && a.supported).map((a) => a.harness)];
    },
    [native, acp, server],
  );
}
