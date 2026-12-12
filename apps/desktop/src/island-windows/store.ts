import { useSyncExternalStore } from "react";
import { invoke, listen, noteSession } from "@/lib/transport";
import type { AgentEvent, SessionIndexItem, SessionSnapshot, SessionStatusEvent, SessionTitleEvent } from "@/types/events";
import { mergeEvents, replaceLive, rowKey, updateAsks, type Ask, type Live, type Row } from "./state";

type State = { rows: Row[]; asks: Ask[]; secrets: string[]; events: AgentEvent[]; preview: string; olderBefore: number | null; error: string };
let state: State = { rows: [], asks: [], secrets: [], events: [], preview: "", olderBefore: null, error: "" };
let viewing: string | null = null;
let started: Promise<unknown> | null = null;
const listeners = new Set<() => void>();
const revisions = new Map<string, number>();
const buffers = new Map<string, { events: AgentEvent[]; statuses: Map<string, string> }>();
const previews = new Map<string, string>();
const tasks = new Map<string, number>();
const secrets = new Map<string, string[]>();
let frame = 0;

function publish(next: Partial<State>) {
  state = { ...state, ...next };
  for (const listener of listeners) listener();
}

function replaceSecrets(server: string, live: Live) {
  secrets.set(server, [...new Set((live.secrets ?? []).filter(request => request.state === "pending" || request.state === "running").map(request => request.sessionId))]);
  publish({ secrets: [...secrets.values()].flat() });
}

function agent(server: string, event: AgentEvent) {
  const key = rowKey(server, event.sessionId);
  noteSession(event.sessionId, server);
  const payload = event.payload;
  if (payload.type === "background_tasks_changed") tasks.set(key, payload.tasks.length);
  if (payload.type === "permission_requested" || payload.type === "questions_asked" || payload.type === "permission_decided") {
    publish({ asks: updateAsks(state.asks, server, event) });
  }
  if (viewing !== key) return;
  if (payload.type === "delta") {
    if (payload.delta === "text_delta") {
      const block = JSON.stringify(payload.block);
      previews.set(block, (previews.get(block) ?? "") + payload.text);
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; publish({ preview: [...previews.values()].join("\n") }); });
    }
    return;
  }
  if ("block" in payload && payload.block) previews.delete(JSON.stringify(payload.block));
  if (payload.type === "turn_completed") previews.clear();
  publish({ events: mergeEvents(state.events, [event]), preview: [...previews.values()].join("\n") });
}

function upsert(server: string, row: SessionIndexItem) {
  noteSession(row.sessionId, server);
  const key = rowKey(server, row.sessionId);
  publish({ rows: [...state.rows.filter(item => rowKey(item.server, item.sessionId) !== key), { ...row, server }] });
}

async function start() {
  await Promise.all([
    listen<AgentEvent>("agent_event", ({ server, payload }) => {
      buffers.get(server)?.events.push(payload);
      agent(server, payload);
    }),
    listen<SessionIndexItem>("session_created", ({ server, payload }) => { revisions.set(server, (revisions.get(server) ?? 0) + 1); upsert(server, payload); }),
    listen<SessionIndexItem>("session_changed", ({ server, payload }) => { revisions.set(server, (revisions.get(server) ?? 0) + 1); upsert(server, payload); }),
    listen<SessionTitleEvent>("session_title", ({ server, payload }) => {
      revisions.set(server, (revisions.get(server) ?? 0) + 1);
      publish({ rows: state.rows.map(row => row.server === server && row.sessionId === payload.sessionId ? { ...row, title: payload.title } : row) });
    }),
    listen<SessionStatusEvent>("session_status", ({ server, payload }) => {
      buffers.get(server)?.statuses.set(payload.sessionId, payload.status);
      revisions.set(server, (revisions.get(server) ?? 0) + 1);
      const key = rowKey(server, payload.sessionId);
      if (payload.status !== "in_progress" && !tasks.get(key)) {
        publish({ asks: state.asks.filter(ask => rowKey(ask.server, ask.event.sessionId) !== key ||
          (ask.event.payload.type === "questions_asked" && ask.event.payload.replyAsMessage)) });
      }
      publish({ rows: state.rows.map(row => rowKey(row.server, row.sessionId) === key ? { ...row, status: payload.status } : row) });
    }),
    listen<{ sessionId: string; requests: { state: string }[] }>("secret_requests_changed", ({ server, payload }) => {
      const current = secrets.get(server) ?? [];
      secrets.set(server, [...current.filter(id => id !== payload.sessionId), ...(payload.requests.some(request => request.state === "pending" || request.state === "running") ? [payload.sessionId] : [])]);
      publish({ secrets: [...secrets.values()].flat() });
    }),
    listen<Live>("live_state", ({ server, payload }) => {
      replaceSecrets(server, payload);
      for (const [key] of tasks) if (key.startsWith(`${server}/`)) tasks.delete(key);
      for (const event of payload.tasks ?? []) {
        if (event.payload.type === "background_tasks_changed") tasks.set(rowKey(server, event.sessionId), event.payload.tasks.length);
      }
      publish({ asks: replaceLive(state.asks, server, payload) });
      void refresh(server);
      if (viewing?.startsWith(`${server}/`)) {
        const row = state.rows.find(row => rowKey(row.server, row.sessionId) === viewing);
        if (row) void view(row);
      }
    }),
  ]);
}

export const connectIsland = () => started ??= start();

/// Replay events received during a snapshot read; an older response must not bring a retired card back.
export async function refresh(server: string) {
  if (buffers.has(server)) return;
  const buffered = { events: [] as AgentEvent[], statuses: new Map<string, string>() };
  const revision = revisions.get(server) ?? 0;
  buffers.set(server, buffered);
  try {
    const [rows, live] = await Promise.all([
      invoke<SessionIndexItem[]>("list_session_index_items", { archived: false }, server),
      invoke<Live>("live_state", {}, server),
    ]);
    for (const row of rows) noteSession(row.sessionId, server);
    replaceSecrets(server, live);
    let asks = replaceLive(state.asks, server, live);
    for (const event of buffered.events) asks = updateAsks(asks, server, event);
    asks = asks.filter(ask => ask.server !== server || !buffered.statuses.has(ask.event.sessionId) || buffered.statuses.get(ask.event.sessionId) === "in_progress" ||
      tasks.get(rowKey(server, ask.event.sessionId)) || (ask.event.payload.type === "questions_asked" && ask.event.payload.replyAsMessage));
    // Keep rows changed during the read; the next refresh will pick up removals.
    const changed = (revisions.get(server) ?? 0) !== revision;
    const current = new Map(state.rows.filter(row => row.server === server).map(row => [row.sessionId, row]));
    publish({
      rows: [...state.rows.filter(row => row.server !== server), ...rows.map(row => changed && current.has(row.sessionId) ? current.get(row.sessionId)! : { ...row, server }),
        ...(changed ? [...current.values()].filter(row => !rows.some(next => next.sessionId === row.sessionId)) : [])],
      asks, error: "",
    });
  } catch (error) { publish({ error: `Could not refresh sessions: ${String(error)}` }); }
  finally { buffers.delete(server); }
}

export async function view(row: Row | null) {
  const key = row && rowKey(row.server, row.sessionId);
  if (viewing !== key) {
    viewing = key;
    previews.clear();
    publish({ events: [], preview: "", olderBefore: null });
  }
  if (!row) return;
  try {
    const snapshot = await invoke<SessionSnapshot | null>("get_session_by_id", { sessionId: row.sessionId, turns: 5 }, row.server);
    if (viewing !== key || !snapshot) return;
    publish({ events: mergeEvents(state.events, snapshot.events), olderBefore: snapshot.olderBefore });
  } catch (error) { if (viewing === key) publish({ error: String(error) }); }
}

export async function older(row: Row) {
  const before = state.olderBefore;
  if (before === null) return;
  const page = await invoke<{ events: AgentEvent[]; olderBefore: number | null }>("get_session_page", { sessionId: row.sessionId, before, turns: 5 }, row.server);
  if (viewing === rowKey(row.server, row.sessionId)) publish({ events: mergeEvents(state.events, page.events), olderBefore: page.olderBefore });
}

export function retire(ask: Ask) {
  const payload = ask.event.payload;
  if (!("requestId" in payload)) return;
  publish({ asks: state.asks.filter(row => row.server !== ask.server || row.event.sessionId !== ask.event.sessionId ||
    !("requestId" in row.event.payload) || row.event.payload.requestId !== payload.requestId) });
}

export function useIslandStore() {
  return useSyncExternalStore(listener => { listeners.add(listener); return () => listeners.delete(listener); }, () => state);
}
