import { useEffect, useState } from "react";

/// The wall clock, ticking once a second only while something is still running.
/// Held in the component that draws the time, so the tick re-renders that leaf
/// and nothing above it.
export function useNow(ticking: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!ticking) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [ticking]);
  return now;
}
