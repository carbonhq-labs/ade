import { useEffect, useMemo, useRef, useState } from "react";

import { isAtomSession } from "@/components/atoms/types";
import { readLocalStorage, writeLocalStorage } from "@/hooks/useLocalStorage";
import { useAgentRecordsVersion } from "@/lib/agentRecords";
import { buildHeatmap, HEATMAP_WEEKS, mergeSides } from "@/lib/home";
import { useLocalServer, useServers } from "@/lib/servers";
import { invoke, LOCAL, type ServerId } from "@/lib/transport";
import type { SessionIndexItem } from "@/types/events";
import type { ProfileUsage } from "@/types/ProfileUsage";
import type { TokenActivity } from "@/types/TokenActivity";

type Reading = {
  usage: ProfileUsage | null;
  status: "loading" | "ready" | "failed" | "outdated" | "offline";
};

function cacheKey(id: ServerId) {
  return `carbon.profile-usage.v1.${id}`;
}

function savedUsage(id: ServerId) {
  const saved = readLocalStorage<ProfileUsage | null>(cacheKey(id), null);
  if (!saved || !Number.isFinite(saved.lifetimeTokens) || !Number.isFinite(saved.undatedTokens)) return null;
  if (saved.longestTurnMs !== null && !Number.isFinite(saved.longestTurnMs)) return null;
  if (!Array.isArray(saved.dailyTokens) || !saved.dailyTokens.every(row =>
    Array.isArray(row) && typeof row[0] === "string" && Number.isFinite(row[1]))) return null;
  if (!Array.isArray(saved.hourlyTokens) || !saved.hourlyTokens.every(row =>
    Array.isArray(row) && row.length === 2 && row.every(Number.isFinite))) return null;
  if (!Array.isArray(saved.sessionStarts) || !saved.sessionStarts.every(start => typeof start === "string")) return null;
  return saved;
}

function saveUsage(id: ServerId, usage: ProfileUsage) {
  // Only the heatmap needs hours and session starts. Allow for a change of time zone.
  const cutoff = Date.now() - (HEATMAP_WEEKS * 7 + 2) * 86_400_000;
  writeLocalStorage(cacheKey(id), {
    ...usage,
    hourlyTokens: usage.hourlyTokens.filter(([hour]) => hour * 3_600_000 >= cutoff),
    sessionStarts: usage.sessionStarts.filter(start => Date.parse(start) >= cutoff),
  });
}

async function readUsage(id: ServerId): Promise<ProfileUsage> {
  const usage = await invoke<ProfileUsage>("profile_usage", {}, id);
  if (usage.hourlyTokens && usage.sessionStarts) return usage;

  // Older servers return just the five statistics. Keep their heatmap in local time too.
  const [activity, open, settled] = await Promise.all([
    invoke<TokenActivity>("token_activity", {}, id),
    invoke<SessionIndexItem[]>("list_session_index_items", { archived: false }, id),
    invoke<SessionIndexItem[]>("list_session_index_items", { archived: true }, id),
  ]);
  return {
    ...usage,
    hourlyTokens: activity.byCwd.flatMap(row => row.hours),
    sessionStarts: mergeSides(open, settled).filter(item => !isAtomSession(item, null)).map(item => item.created),
  };
}

function combine(readings: ProfileUsage[]) {
  const daily = new Map<string, number>();
  let lifetimeTokens = 0;
  let undatedTokens = 0;
  let longestTurnMs: number | null = null;
  for (const usage of readings) {
    lifetimeTokens += usage.lifetimeTokens;
    undatedTokens += usage.undatedTokens;
    if (usage.longestTurnMs !== null) longestTurnMs = Math.max(longestTurnMs ?? 0, usage.longestTurnMs);
    for (const [date, count] of usage.dailyTokens) daily.set(date, (daily.get(date) ?? 0) + count);
  }
  const dailyTokens = [...daily].sort(([a], [b]) => a.localeCompare(b));
  const heatmap = buildHeatmap(
    readings.flatMap(usage => usage.sessionStarts.map(created => ({ created }))),
    new Date(), HEATMAP_WEEKS, readings.flatMap(usage => usage.hourlyTokens),
  );
  return { usage: readings.length ? { lifetimeTokens, undatedTokens, longestTurnMs, dailyTokens } : null, heatmap };
}

export function useProfileUsage() {
  const local = useLocalServer();
  const remotes = useServers();
  const machines = useMemo(() => [
    { id: LOCAL, name: "This Mac", connected: !local || local.status === "connected" },
    ...remotes.map(({ id, name, status }) => ({ id, name, connected: status === "connected" })),
  ], [local, remotes]);
  const [readings, setReadings] = useState(() => new Map<ServerId, Reading>());
  // Retain the request for this connection so a rename cannot trigger another ledger scan.
  const requests = useRef(new Map<ServerId, Promise<ProfileUsage>>());
  const [attempt, setAttempt] = useState(0);
  // A changed answer on reading agent records changes every count, so each machine is read again.
  const recordsVersion = useAgentRecordsVersion();
  const readVersion = useRef(recordsVersion);
  if (readVersion.current !== recordsVersion) {
    readVersion.current = recordsVersion;
    requests.current.clear();
  }

  useEffect(() => () => requests.current.clear(), []);
  useEffect(() => {
    const current = requests.current;
    for (const id of current.keys()) {
      if (!machines.some(machine => machine.id === id && machine.connected)) current.delete(id);
    }
    for (const { id, connected } of machines) {
      if (current.has(id)) continue;
      const update = (status: Reading["status"], usage?: ProfileUsage) => setReadings(previous => {
        const last = previous.get(id);
        if (last?.status === status && !usage) return previous;
        const next = new Map(previous);
        next.set(id, { status, usage: usage ?? (last ? last.usage : savedUsage(id)) });
        return next;
      });
      if (!connected) {
        update("offline");
        continue;
      }
      update("loading");
      const request = readUsage(id);
      current.set(id, request);
      void request.then(usage => {
        if (current.get(id) !== request) return;
        saveUsage(id, usage);
        update("ready", usage);
      }, error => {
        if (current.get(id) === request) update(String(error).includes("unknown command") ? "outdated" : "failed");
      });
    }
  }, [machines, attempt, recordsVersion]);

  const today = new Date().toDateString();
  const combined = useMemo(() => combine(machines.flatMap(({ id }) => readings.get(id)?.usage ?? [])), [machines, readings, today]);
  const notes: string[] = [];
  let loading = false;
  const failed: ServerId[] = [];
  for (const { id, name } of machines) {
    const reading = readings.get(id);
    if (reading?.status === "ready") continue;
    if (reading?.status === "failed") failed.push(id);
    const pending = !reading || reading.status === "loading";
    loading ||= pending;
    const state = reading?.usage ? "stale" : pending ? "loading" : "unavailable";
    notes.push(`${name} (${state}${reading?.status === "outdated" ? ", update required" : ""})`);
  }
  const retry = failed.length ? () => {
    for (const id of failed) requests.current.delete(id);
    setAttempt(n => n + 1);
  } : null;
  const heatmap = combined.usage ? combined.heatmap : loading ? "loading" as const : "unavailable" as const;
  // An older server sends no flag, and always read the agents' records.
  const holdingBack = machines.filter(({ id }) => readings.get(id)?.usage?.readsAgentRecords === false);
  // Machines are named only where some, not all, hold back.
  const withoutAgentRecords = holdingBack.length === 0 ? null
    : holdingBack.length === machines.length ? [] : holdingBack.map(({ name }) => name);
  return { usage: combined.usage, heatmap, notes, retry, loading, withoutAgentRecords };
}
