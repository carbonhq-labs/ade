import { useSyncExternalStore } from "react";

import { invoke, type ServerId } from "@/lib/transport";

/// Whether each server may read Claude Code's and Codex's own session records
/// for token counts (`read_agent_records`, #10). Every server reads its own
/// machine, so each keeps its own answer; Settings writes one answer to all.

let version = 0;
const listeners = new Set<() => void>();

/// Bumped whenever an answer changes, so the token counts read again.
export function useAgentRecordsVersion(): number {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => version,
  );
}

/// One server's answer: `null` where it was never given, which reads as no.
export function readAgentRecords(server: ServerId): Promise<boolean | null> {
  return invoke<boolean | null>("agent_records_reading", {}, server);
}

/// Writes one answer to every server named. A no also deletes each one's ledger.
/// Answers the servers that refused, by id.
export async function setAgentRecords(on: boolean, servers: ServerId[]): Promise<ServerId[]> {
  const results = await Promise.allSettled(
    servers.map((server) => invoke("set_agent_records_reading", { on }, server)),
  );
  version++;
  for (const listener of listeners) listener();
  return servers.filter((_, i) => results[i].status === "rejected");
}
