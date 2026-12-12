"use client";

import { useEffect, useSyncExternalStore } from "react";

type State = { ready: boolean; counts: Record<string, number>; voted: Set<string> };

// One read serves every card on the page, so the cards share this store
// rather than each asking the server.
let state: State = { ready: false, counts: {}, voted: new Set() };
let loading: Promise<void> | undefined;
const listeners = new Set<() => void>();

function set(next: State) {
  state = next;
  listeners.forEach((listener) => listener());
}

function load() {
  loading ??= fetch("/api/roadmap/votes", { cache: "no-store" })
    .then(async (response) => {
      if (!response.ok) return;
      const { counts, voted } = (await response.json()) as { counts: Record<string, number>; voted: string[] };
      set({ ready: true, counts, voted: new Set(voted) });
    })
    .catch(() => {});
  return loading;
}

function withVote(from: State, id: string, up: boolean, count: number): State {
  const voted = new Set(from.voted);
  if (up) voted.add(id);
  else voted.delete(id);
  return { ...from, counts: { ...from.counts, [id]: count }, voted };
}

/// Shows the vote at once and settles on the server's count, or puts the old one back.
async function toggle(id: string) {
  const before = state;
  const up = !before.voted.has(id);
  set(withVote(before, id, up, Math.max(0, (before.counts[id] ?? 0) + (up ? 1 : -1))));
  try {
    const response = await fetch("/api/roadmap/votes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, up }),
    });
    if (!response.ok) throw new Error(String(response.status));
    const { count } = (await response.json()) as { count: number };
    set(withVote(state, id, up, count));
  } catch {
    set(withVote(state, id, !up, before.counts[id] ?? 0));
  }
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

const SERVER: State = { ready: false, counts: {}, voted: new Set() };

/// The upvote box in a roadmap card's corner. Draws nothing until the counts
/// arrive, and nothing at all when voting is unavailable, so no card shows a
/// count that might be wrong.
export function Vote({ id, title }: { id: string; title: string }) {
  const { ready, counts, voted } = useSyncExternalStore(subscribe, () => state, () => SERVER);
  useEffect(() => void load(), []);
  if (!ready) return null;

  const count = counts[id] ?? 0;
  const on = voted.has(id);
  return (
    <button
      type="button"
      onClick={() => toggle(id)}
      aria-pressed={on}
      aria-label={`Upvote ${title}, ${count} ${count === 1 ? "vote" : "votes"}`}
      className={`absolute top-3.5 right-4 z-20 flex h-6 cursor-pointer items-center gap-1.5 rounded-[6px] border px-2 text-[12px] leading-4 tracking-[-0.01em] tabular-nums transition-[transform,background-color,border-color,color] duration-150 active:scale-95 ${
        on
          ? "border-white bg-white text-[#0A0A0A] light:border-[#0A0A0A] light:bg-[#0A0A0A] light:text-white"
          : "border-white/15 bg-[#0e0e0f] text-white hover:border-white/35 light:border-black/10 light:bg-white light:text-[#0A0A0A] light:hover:border-black/30"
      }`}
    >
      <svg viewBox="0 0 16 14" aria-hidden="true" className="h-2 w-2.5">
        <path
          d="M6.7 1.75a1.5 1.5 0 0 1 2.6 0l5.1 8.75a1.5 1.5 0 0 1-1.3 2.25H2.9a1.5 1.5 0 0 1-1.3-2.25z"
          fill={on ? "currentColor" : "none"}
          stroke="currentColor"
          strokeWidth="2"
          strokeLinejoin="round"
        />
      </svg>
      {count}
    </button>
  );
}
