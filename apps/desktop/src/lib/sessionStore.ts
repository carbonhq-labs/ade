import { useCallback, useRef, useSyncExternalStore } from "react";

import type { Working } from "@/hooks/useSessions";
import type { AgentEvent, SessionSnapshot } from "@/types/events";

/// A loaded session as `App` sees it: everything but its events. What a
/// session-wide surface needs — where it runs, what it is called, which page of
/// its log is loaded — and nothing that moves on every event.
export type SessionShape = Omit<SessionSnapshot, "events">;

/// Every loaded transcript, outside React state (#400).
///
/// Held in `useSessions` as state, every committed event re-rendered all of
/// `App` — sidebar, toolbar, rail, a hundred-odd tooltips and ten scans of the
/// transcript — and an off-screen session did the same every 250ms. Here an
/// event notifies only who reads that one session; `App` hears of a session
/// arriving, leaving or changing a field other than `events`, through
/// [`useSessionShapes`], whose list is rebuilt only then.
let list: SessionSnapshot[] = [];
let byId = new Map<string, SessionSnapshot>();
let shapes: SessionShape[] = [];
const shapeListeners = new Set<() => void>();
const idListeners = new Map<string, Set<() => void>>();

/// Every loaded session, events included. For handlers and effects; a render
/// reading this would miss the events that change it — use [`useSession`].
export function getSessions(): SessionSnapshot[] {
  return list;
}

/// One loaded session, events included, or null where it is not loaded.
export function getSession(sessionId: string): SessionSnapshot | null {
  return byId.get(sessionId) ?? null;
}

/// The same fields but `events`, compared by identity.
function sameShape(a: SessionSnapshot, b: SessionSnapshot): boolean {
  const keys = Object.keys(a) as (keyof SessionSnapshot)[];
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((k) => k === "events" || a[k] === b[k]);
}

function shapeOf({ events: _events, ...rest }: SessionSnapshot): SessionShape {
  return rest;
}

/// Replaces the list, the way `setState` would — a value or an updater over the
/// current one — and notifies the readers of every session whose object moved.
/// Applied at once, never queued: unlike a React updater, `prev` is always the
/// newest list, and the updater runs exactly once.
export function setSessions(next: SessionSnapshot[] | ((prev: SessionSnapshot[]) => SessionSnapshot[])): void {
  const prev = list;
  const value = typeof next === "function" ? next(prev) : next;
  if (value === prev) return;

  const nextById = new Map<string, SessionSnapshot>();
  const moved: string[] = [];
  let reshaped = value.length !== prev.length;
  value.forEach((s, i) => {
    nextById.set(s.sessionId, s);
    const old = byId.get(s.sessionId);
    if (old === s) {
      if (prev[i] !== s) reshaped = true;
      return;
    }
    moved.push(s.sessionId);
    if (!old || prev[i]?.sessionId !== s.sessionId || !sameShape(old, s)) reshaped = true;
  });
  for (const id of byId.keys()) {
    if (!nextById.has(id)) {
      moved.push(id);
      reshaped = true;
    }
  }

  const oldById = byId;
  list = value;
  byId = nextById;
  if (reshaped) {
    // A session whose fields held keeps its shape object, so a memo over one
    // row survives another arriving.
    const kept = new Map(shapes.map((shape) => [shape.sessionId, shape]));
    shapes = value.map((s) => {
      const old = oldById.get(s.sessionId);
      const shape = kept.get(s.sessionId);
      return old && shape && sameShape(old, s) ? shape : shapeOf(s);
    });
    for (const listener of [...shapeListeners]) listener();
  }
  for (const id of moved) {
    const listeners = idListeners.get(id);
    if (listeners) for (const listener of [...listeners]) listener();
  }
}

function subscribeShapes(listener: () => void): () => void {
  shapeListeners.add(listener);
  return () => shapeListeners.delete(listener);
}

function subscribeId(sessionId: string, listener: () => void): () => void {
  let set = idListeners.get(sessionId);
  if (!set) idListeners.set(sessionId, (set = new Set()));
  set.add(listener);
  return () => {
    set.delete(listener);
    if (set.size === 0) idListeners.delete(sessionId);
  };
}

/// Every loaded session without its events. Re-renders only when one arrives,
/// leaves or changes a field other than `events`.
export function useSessionShapes(): SessionShape[] {
  return useSyncExternalStore(subscribeShapes, () => shapes);
}

/// One loaded session, events included, re-rendering on its own changes alone.
export function useSession(sessionId: string | null | undefined): SessionSnapshot | null {
  const subscribe = useCallback(
    (listener: () => void) => (sessionId ? subscribeId(sessionId, listener) : () => {}),
    [sessionId],
  );
  return useSyncExternalStore(subscribe, () => (sessionId ? byId.get(sessionId) ?? null : null));
}

/// Each session's blank-screen wait, beside its events for the same reason: it
/// flips twice per tool call and ticks a few times a second through a thinking
/// block, and as state in `useSessions` every tick re-rendered all of `App`
/// for a value only the transcript draws.
let working: Record<string, Working | null> = {};
const workingListeners = new Map<string, Set<() => void>>();

/// Every session's wait as it stands, for a handler or an effect.
export function getWorking(): Record<string, Working | null> {
  return working;
}

/// Replaces the map from an updater, notifying the readers of each session it moved.
export function setWorking(update: (prev: Record<string, Working | null>) => Record<string, Working | null>): void {
  const prev = working;
  const next = update(prev);
  if (next === prev) return;
  working = next;
  for (const id of new Set([...Object.keys(prev), ...Object.keys(next)])) {
    if (prev[id] === next[id]) continue;
    const listeners = workingListeners.get(id);
    if (listeners) for (const listener of [...listeners]) listener();
  }
}

/// One session's wait, re-rendering on its changes alone.
export function useWorking(sessionId: string | null | undefined): Working | null {
  const subscribe = useCallback(
    (listener: () => void) => {
      if (!sessionId) return () => {};
      let set = workingListeners.get(sessionId);
      if (!set) workingListeners.set(sessionId, (set = new Set()));
      set.add(listener);
      return () => {
        set.delete(listener);
        if (set.size === 0) workingListeners.delete(sessionId);
      };
    },
    [sessionId],
  );
  return useSyncExternalStore(subscribe, () => (sessionId ? working[sessionId] ?? null : null));
}

/// The full session a pane was handed the shape of: the store's copy, or the
/// handed object itself where it carries events and the store has none — a demo
/// mounting a pane over a faked session.
export function usePaneSession(session: SessionShape | SessionSnapshot | null | undefined): SessionSnapshot | null {
  const stored = useSession(session?.sessionId);
  if (stored) return stored;
  return session && "events" in session ? session : null;
}

/// Equal to `depth` levels down — arrays, maps, sets and plain objects compared
/// by their members, anything below by identity. For a derivation that rebuilds
/// its answer on every scan: events keep their identity across scans, so a
/// value built from them compares equal until one of them actually changed.
export function similar(a: unknown, b: unknown, depth = 3): boolean {
  if (Object.is(a, b)) return true;
  if (depth <= 0 || typeof a !== "object" || typeof b !== "object" || !a || !b) return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    return a.every((x, i) => similar(x, b[i], depth - 1));
  }
  if (a instanceof Map) {
    if (!(b instanceof Map) || a.size !== b.size) return false;
    for (const [k, v] of a) if (!b.has(k) || !similar(v, b.get(k), depth - 1)) return false;
    return true;
  }
  if (a instanceof Set) {
    if (!(b instanceof Set) || a.size !== b.size) return false;
    for (const v of a) if (!b.has(v)) return false;
    return true;
  }
  if (Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((k) => similar((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], depth - 1));
}

const NO_EVENTS: AgentEvent[] = [];

/// What `derive` makes of one session's events, re-rendering only when that
/// answer changes by `equal` — so a value that moves once a turn costs one
/// render a turn, however many events arrive. `derive` runs on every change to
/// the session; keep it a pure scan.
export function useSessionDerived<T>(
  sessionId: string | null | undefined,
  derive: (events: AgentEvent[], session: SessionSnapshot | null) => T,
  equal: (a: T, b: T) => boolean = Object.is,
): T {
  const cache = useRef<{ session: SessionSnapshot | null; derive: typeof derive; value: T } | null>(null);
  const subscribe = useCallback(
    (listener: () => void) => (sessionId ? subscribeId(sessionId, listener) : () => {}),
    [sessionId],
  );
  const read = (): T => {
    const session = sessionId ? byId.get(sessionId) ?? null : null;
    const held = cache.current;
    if (held && held.session === session && held.derive === derive) return held.value;
    const fresh = derive(session?.events ?? NO_EVENTS, session);
    const value = held && equal(held.value, fresh) ? held.value : fresh;
    cache.current = { session, derive, value };
    return value;
  };
  return useSyncExternalStore(subscribe, read);
}
