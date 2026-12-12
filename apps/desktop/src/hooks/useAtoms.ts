import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { atomActivity, RESTING, type AtomActivity } from "@/components/atoms/activity";
import { applyMove, type AtomMove } from "@/components/atoms/atomOrder";
import type { AtomInventory } from "@/components/atoms/types";
import { invoke, listen, LOCAL } from "@/lib/transport";
import type { AgentEvent, SessionIndexItem } from "@/types/events";

const timezone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/// Atoms live on This Mac's server. Read once at start, so the sidebar can
/// leave their chats out, then polled while the page is open.
///
/// `listed` says the sidebar already holds the active list. When it shows the
/// settled one, the Atoms' chats and tasks are in neither, so the active list
/// is read here on the same clock and returned as `active`, null until this
/// stint's first read lands.
export function useAtoms(open: boolean, listed: boolean) {
  const [inventory, setInventory] = useState<AtomInventory | null>(null);
  // A new object each time the sidebar changes side, so a read made while it
  // last showed settled sessions can't stand in for this stint's.
  const stint = useMemo(() => ({ listed }), [listed]);
  const [read, setRead] = useState<ActiveRead | null>(null);
  const [error, setError] = useState("");
  const generation = useRef(0);
  // Moves sent and not yet answered. A read landing meanwhile may predate one
  // and would draw the Atom back where it was, so it is not applied.
  const moving = useRef(0);
  const [activity, setActivity] = useState<ReadonlyMap<string, AtomActivity>>(new Map());
  const sessionKey = inventory?.atoms.map(atom => atom.sessionId).join("\n") ?? "";
  useEffect(() => {
    const ids = new Set(sessionKey.split("\n").filter(Boolean));
    setActivity(prev => [...prev.keys()].some(id => !ids.has(id))
      ? new Map([...prev].filter(([id]) => ids.has(id))) : prev);
    if (!ids.size) return;
    // Tool completions can be missed while disconnected. A new connection starts with live_state.
    const reconnect = listen("live_state", ({ server }) => {
      if (server === LOCAL) setActivity(prev => prev.size ? new Map() : prev);
    });
    const events = listen<AgentEvent>("agent_event", ({ server, payload: event }) => {
      if (server !== LOCAL || !ids.has(event.sessionId) || event.subagent) return;
      if (event.payload.type === "delta" && event.payload.delta !== "block_start") return;
      setActivity(prev => {
        const current = prev.get(event.sessionId) ?? RESTING;
        const next = atomActivity(current, event.payload);
        return next === current ? prev : new Map(prev).set(event.sessionId, next);
      });
    });
    return () => {
      void reconnect.then(remove => remove());
      void events.then(remove => remove());
    };
  }, [sessionKey]);
  const refresh = useCallback(async () => {
    const read = ++generation.current;
    try {
      const next = await invoke<AtomInventory>(
        "atom_list",
        { harness: null, timezone: timezone() },
        LOCAL,
      );
      const items = listed
        ? null
        : await invoke<SessionIndexItem[]>("list_session_index_items", { archived: false }, LOCAL).catch(() => null);
      if (generation.current === read && !moving.current) {
        // Kept when unchanged: each new object re-renders all of App, every 3s.
        setInventory((prev) => (prev && JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
        if (items) setRead((prev) => (prev?.stint === stint && JSON.stringify(prev.items) === JSON.stringify(items) ? prev : { stint, items }));
        setError("");
      }
    } catch (e) {
      if (generation.current === read) setError(String(e));
    }
  }, [listed, stint]);
  useEffect(() => {
    let live = true;
    let timer: number;
    const poll = async () => {
      await refresh();
      if (live) timer = window.setTimeout(poll, open ? 3000 : 60_000);
    };
    void poll();
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [open, refresh]);

  // Another client's move or edit, so this one redraws now rather than at its
  // next poll, up to a minute away while the page is closed.
  useEffect(() => {
    const changed = listen("atoms_changed", ({ server }) => {
      if (server === LOCAL) void refresh();
    });
    return () => void changed.then((remove) => remove());
  }, [refresh]);

  /// Draws the move at once, then sends it. A refusal rejects, and the read
  /// after it puts the server's order back.
  const move = useCallback(async (next: AtomMove) => {
    moving.current++;
    generation.current++;
    setInventory((prev) => prev && { ...prev, atoms: [...applyMove(prev.atoms, next)] });
    try {
      await invoke("atom_move", next, LOCAL);
    } finally {
      moving.current--;
      void refresh();
    }
  }, [refresh]);

  const act = useCallback(async <T,>(command: string, args: Record<string, unknown>): Promise<T> => {
    const out = await invoke<T>(command, args, LOCAL);
    await refresh();
    return out;
  }, [refresh]);

  return { inventory, active: currentRead(read, stint), activity, error, refresh, act, move };
}

type ActiveRead = { stint: object; items: SessionIndexItem[] };

/// The active list as last read, if that read belongs to the current stint.
/// An older one is missing every session started since, and the Atoms strip
/// would close those sessions' tabs as settled (#295).
export function currentRead(read: ActiveRead | null, stint: object): SessionIndexItem[] | null {
  return read && read.stint === stint ? read.items : null;
}
