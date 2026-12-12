import { useSyncExternalStore } from "react";

/// The local day together with the zone it is read in. A zone change keeps the
/// date but moves every clock time and day boundary drawn from it, so the zone
/// and its offset are part of the key, not the date alone.
export function clockKey(now: Date = new Date()): string {
  return `${now.toDateString()}|${Intl.DateTimeFormat().resolvedOptions().timeZone}|${now.getTimezoneOffset()}`;
}

/// How often the zone is read again while the window stays focused: a zone
/// change raises no event a page can hear.
const RECHECK_MS = 60_000;

/// Calls `onChange` whenever `clockKey` may have moved: at local midnight, once
/// a minute, and when the window comes back. A timer alone can sleep through
/// midnight with the Mac. React compares the key itself, so a call that finds
/// nothing changed renders nothing.
export function subscribeClock(onChange: () => void): () => void {
  let midnight: ReturnType<typeof setTimeout>;
  const armMidnight = () => {
    clearTimeout(midnight);
    const now = new Date();
    const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    // A second late, so a timer firing a hair early still lands on the new day.
    midnight = setTimeout(() => {
      onChange();
      armMidnight();
    }, next.getTime() - now.getTime() + 1000);
  };
  const wake = () => {
    onChange();
    armMidnight();
  };
  armMidnight();
  const recheck = setInterval(onChange, RECHECK_MS);
  window.addEventListener("focus", wake);
  document.addEventListener("visibilitychange", wake);
  return () => {
    clearTimeout(midnight);
    clearInterval(recheck);
    window.removeEventListener("focus", wake);
    document.removeEventListener("visibilitychange", wake);
  };
}

/// `clockKey`, re-rendering when it changes. For text that says "Today" or a
/// clock time, which would otherwise keep a stale reading until something else
/// re-rendered it.
export function useToday(): string {
  return useSyncExternalStore(subscribeClock, () => clockKey());
}
