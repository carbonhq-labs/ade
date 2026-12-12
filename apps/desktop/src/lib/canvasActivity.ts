import { useSyncExternalStore } from "react";

import { canvasKey, type CanvasFile } from "@/lib/canvasFile";
import { listen, qualify } from "@/lib/transport";

type Activity =
  | { kind: "started"; run: number; file: CanvasFile }
  | { kind: "finished"; run: number };

const HOLD_MS = 8_000;
const RUN_CAP_MS = 60_000;
const marks = new Map<string, { runs: Set<string>; timer: ReturnType<typeof setTimeout> }>();
const subscribers = new Set<() => void>();

function subscribe(notify: () => void) {
  subscribers.add(notify);
  return () => { subscribers.delete(notify); };
}

function mark(key: string, runs: Set<string>) {
  clearTimeout(marks.get(key)?.timer);
  marks.set(key, {
    runs,
    timer: setTimeout(() => {
      marks.delete(key);
      subscribers.forEach((notify) => notify());
    }, runs.size ? RUN_CAP_MS : HOLD_MS),
  });
}

export function listenForCanvasActivity() {
  return listen<Activity>("canvas_activity", ({ payload, server }) => {
    const run = JSON.stringify([server, payload.run]);
    if (payload.kind === "started") {
      const { file } = payload;
      const key = canvasKey({ ...file, project: qualify(file.project, server) });
      mark(key, new Set(marks.get(key)?.runs).add(run));
    } else {
      for (const [key, { runs }] of marks) {
        if (runs.delete(run)) mark(key, runs);
      }
    }
    subscribers.forEach((notify) => notify());
  });
}

export function useCanvasActivity(file: CanvasFile | undefined) {
  const key = file && canvasKey(file);
  return useSyncExternalStore(subscribe, () => key !== undefined && marks.has(key));
}
