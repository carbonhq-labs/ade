import { useCallback, useEffect, useRef, useState } from "react";

import { listen, LOCAL } from "@/lib/transport";
import {
  fetchOwnerProfile, readUserProfile, sameProfile, saveUserProfile, setOwnerProfile, syncOwnerProfile,
  type UserProfile,
} from "@/lib/userProfile";

/// The user's profile as the rail and Settings show it: this device's cache at
/// first, then the Carbon server's once it answers, kept current as another
/// client changes it. A server too old to keep one leaves the cache in charge.
export function useOwnerProfile() {
  const [profile, setProfile] = useState(readUserProfile);
  // Only the newest read may land, and none that a save started or ran
  // beside: its answer may predate the save. A refresh asked for during a
  // save is deferred instead, then taken fresh once the last save settles,
  // since the server may send another client's change before this save's reply.
  const latestRead = useRef(0);
  const saveEpoch = useRef(0);
  const saving = useRef(0);
  const dirty = useRef(false);
  const synced = useRef(false);
  const refresh = useRef<() => void>(() => {});

  // The cache and what is on screen move together, or a discarded answer
  // leaves the next launch drawing a profile the rail never showed. The one
  // exception is a profile the server could not take yet: the cache keeps it
  // so the next load can offer it again.
  const accept = useCallback((next: UserProfile, cache = true) => {
    if (cache) saveUserProfile(next);
    setProfile((shown) => sameProfile(shown, next) ? shown : next);
  }, []);

  useEffect(() => {
    let active = true;
    const load = () => {
      if (saving.current) {
        dirty.current = true;
        return;
      }
      const read = ++latestRead.current;
      const epoch = saveEpoch.current;
      const answer = synced.current
        ? fetchOwnerProfile().then((profile) => ({ profile, offered: true }))
        : syncOwnerProfile();
      answer.then(({ profile: server, offered }) => {
        synced.current = offered;
        if (!active || read !== latestRead.current) return;
        if (epoch === saveEpoch.current) accept(server, offered);
        else load();
      }, () => {});
    };
    refresh.current = load;
    load();
    // A profile change arrives as `board_changed` naming no channel.
    const changed = listen<{ channels?: string[] } | null>("board_changed", ({ server, payload }) => {
      if (server === LOCAL && !payload?.channels?.length) load();
    });
    const reconnect = listen("live_state", ({ server }) => {
      if (server === LOCAL) load();
    });
    return () => {
      active = false;
      refresh.current = () => {};
      for (const subscription of [changed, reconnect]) void subscription.then((stop) => stop(), () => {});
    };
  }, [accept]);

  // Saves go one at a time: the server takes concurrent requests in any
  // order, so two in flight could leave the older one written last.
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  const save = useCallback(async (next: UserProfile) => {
    saving.current++;
    saveEpoch.current++;
    const turn = queue.current;
    let settle!: () => void;
    queue.current = new Promise<void>((done) => { settle = done; });
    try {
      await turn;
      let saved: UserProfile;
      try {
        saved = await setOwnerProfile(next);
      } catch (reason) {
        if (!/unknown command/i.test(String(reason))) throw reason;
        // A server too old to keep a profile leaves the cache as its only copy.
        if (!saveUserProfile(next)) throw new Error("This device's storage is full.");
        saved = next;
      }
      accept(saved);
    } finally {
      settle();
      saving.current--;
      saveEpoch.current++;
      if (!saving.current && dirty.current) {
        dirty.current = false;
        refresh.current();
      }
    }
  }, [accept]);

  return [profile, save] as const;
}
