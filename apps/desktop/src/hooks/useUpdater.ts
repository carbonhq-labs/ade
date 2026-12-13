import { useCallback, useEffect, useRef, useState } from "react";

import { invoke, listen } from "@/lib/transport";

import { useLocalStorage } from "@/hooks/useLocalStorage";
import type { InstallError, UpdateChannel, UpdateStatus } from "@/types/events";

// How old the last good check may get. Well under a day, so a failed check or
// two still leaves the app checking at least daily.
const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

// How often staleness is judged. Timers stop while the Mac sleeps, so a 6h
// interval on its own could go days on a laptop that sleeps most of the time;
// the wall clock keeps running, and a short tick compares against it.
const TICK_MS = 60 * 60 * 1000;

// Long enough to read, short enough that an answer to a question already asked
// doesn't settle in as a second permanent row.
const VERDICT_MS = 4000;

/// What something the reader asked for is doing.
///
/// The scheduled check has no such state and wants none — it stays silent
/// unless it found something, because nobody asked it. The menu item is a
/// question, so it is answered either way, including when the answer is that
/// nothing happened.
///
/// The two install failures ride here rather than on a prop of their own, since
/// the footer has one line to say things in either way. They are the verdicts
/// that do not retire themselves — both leave the reader with something to do,
/// where a check that found nothing leaves them with nothing.
export type ManualCheck =
  | "idle"
  | "checking"
  | "up_to_date"
  | "failed"
  | "install_failed"
  | "relaunch_failed";

/// The sentence a failed install has to say, or `null` for every other state.
///
/// Shared, because the sidebar row and the Settings row draw the same verdict
/// and a reader who pressed the button in Settings must not have to find the
/// sidebar behind the dialog to learn what happened.
///
/// The two sentences name different cures on purpose: the first is a swap that
/// did not complete, so the button beside it is the answer; the second is an
/// update that landed and did not come up, where only opening it again
/// finishes. Neither promises what the tree looks like — see `InstallError`.
export function updateFailure(manual: ManualCheck): string | null {
  if (manual === "install_failed") return "Couldn't install the update.";
  if (manual === "relaunch_failed")
    return "Update installed. Quit and open Carbon again.";
  return null;
}

/// Checks for an update on launch and on an interval, and holds what the
/// backend reports back.
///
/// `null` is the resting state and covers every failure: a check that can't
/// reach the manifest emits nothing, so no network is silent rather than an
/// error the reader can do nothing about.
export function useUpdater() {
  // Start stable even if an old pre-1.0 install saved ade.updateChannel.
  const [beta, setBetaUpdates] = useLocalStorage("ade.betaUpdates", false);
  const channel: UpdateChannel = beta === true ? "beta" : "stable";
  const channelRef = useRef(channel);
  channelRef.current = channel;
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  const [manual, setManual] = useState<ManualCheck>("idle");

  // Read inside the check's own promise, which resolves long after the closure
  // that started it was made — on a run that finds something, only once the
  // whole bundle has downloaded.
  const statusRef = useRef(status);
  statusRef.current = status;

  // A check runs the download too, so a second one overlapping the first would
  // fetch the same bundle twice. StrictMode's double effect makes that the
  // normal case in dev rather than a race worth waving at.
  const inFlight = useRef(false);

  // The check itself is built inside the effect, so a caller outside reaches it
  // through a ref rather than the effect being pulled apart to expose it.
  const checkRef = useRef<(byHand?: boolean) => void>(() => {});

  // Wall-clock time the next scheduled check is due. A failed check retries a
  // tick later rather than at once, or every window focus while offline would
  // fire another.
  const nextCheckAt = useRef(0);

  useEffect(() => {
    setStatus(null);
    setManual("idle");
    const unlisten = listen<{ channel: UpdateChannel; status: UpdateStatus }>("update_status", ({ payload }) => {
      if (payload.channel !== channelRef.current) return;
      statusRef.current = payload.status;
      setStatus(payload.status);
    });

    // A check still running is its own answer — so the guard returns before
    // `manual` is touched, rather than leaving it stuck on "checking" for a run
    // that never started. A bundle already downloaded is no reason to stop:
    // the backend judges the manifest against that bundle, so a release newer
    // than it is still found and replaces it, and the same one is not fetched
    // again.
    const check = (byHand = false) => {
      if (inFlight.current) return;
      inFlight.current = true;
      if (byHand) setManual("checking");
      void invoke("check_update", { channel })
        .then(() => {
          if (channel !== channelRef.current) return;
          nextCheckAt.current = Date.now() + CHECK_INTERVAL_MS;
          if (!byHand) return;
          // The command emits nothing and still resolves when there is nothing
          // newer, so a status that never arrived is the whole of the signal.
          setManual(statusRef.current ? "idle" : "up_to_date");
        })
        .catch((e) => {
          if (channel !== channelRef.current) return;
          if (statusRef.current?.state === "downloading") setStatus(null);
          console.warn("[update check]", e);
          nextCheckAt.current = Date.now() + TICK_MS;
          // Silence is right for the scheduled check — being offline is not
          // something the reader can act on — but this one was asked for, and
          // an unanswered question reads as a broken menu item.
          if (byHand) setManual("failed");
        })
        .finally(() => {
          inFlight.current = false;
          // A switch during a download owes the newly selected channel a check.
          if (channel !== channelRef.current) checkRef.current();
        });
    };

    checkRef.current = check;
    check();
    const checkIfStale = () => {
      if (Date.now() >= nextCheckAt.current) check();
    };
    const timer = setInterval(checkIfStale, TICK_MS);
    // Coming back to the window is the moment after a wake the reader looks,
    // and the tick may still be up to an hour away.
    window.addEventListener("focus", checkIfStale);
    const unlistenMenu = listen("check_update_requested", () => check(true));

    return () => {
      void unlisten.then((f) => f());
      void unlistenMenu.then((f) => f());
      clearInterval(timer);
      window.removeEventListener("focus", checkIfStale);
    };
  }, [channel]);

  // Both verdicts retire themselves. Neither is a state the app should still be
  // in when the reader next looks at the sidebar.
  useEffect(() => {
    if (manual !== "up_to_date" && manual !== "failed") return;
    const timer = setTimeout(() => setManual("idle"), VERDICT_MS);
    return () => clearTimeout(timer);
  }, [manual]);

  // The backend launches the new bundle and *then* asks to exit, so a rejection
  // here is a real answer rather than the silence a diverging call left behind.
  // Resolving usually means the process is about to die, and the state written
  // on that path is never painted.
  //
  // The stage is read off the error's own tag, never its message. An unshaped
  // rejection — the IPC itself failing — reads as `install`, the safe half:
  // claiming a swap that never happened sends the reader to quit for nothing,
  // where the other way round costs one press of a button that then works.
  const install = useCallback(() => {
    setManual("idle");
    return invoke("install_update", { channel: channelRef.current }).catch((e: unknown) => {
      console.error("[update install]", e);
      const stage = (e as InstallError | null)?.stage;
      setManual(stage === "relaunch" ? "relaunch_failed" : "install_failed");
    });
  }, []);

  // Same path the menu item takes, so a check asked for in Settings and one
  // asked for from the menu bar are one thing with one in-flight guard.
  const checkNow = useCallback(() => checkRef.current(true), []);

  return { channel, setBetaUpdates, status, manual, install, checkNow };
}
