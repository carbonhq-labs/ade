import { useEffect, useSyncExternalStore } from "react";

import { channel } from "@/lib/channel";
import { invoke, listen, LOCAL, type ServerEvent } from "@/lib/transport";

export type BrowserDownload = { id: string; sessionId: string; name: string; url: string; at: number } & (
  | { state: "receiving"; progress: number | null }
  | { state: "saved"; path: string; size: number; available: boolean }
  | { state: "failed"; error: string }
  | { state: "canceled" }
);

type DownloadNotice = Extract<BrowserDownload, { state: "saved" | "failed" }>;
type DownloadAction =
  | { kind: "folder" }
  | { kind: "open" | "reveal" | "remove"; id: string };

const notices = new Map<string, DownloadNotice>();
const { emit: notify, subscribe } = channel<void>();
let downloads: BrowserDownload[] = [];
let listening: Promise<unknown> | undefined;
let pending: Map<string, BrowserDownload | null> | null = null;

function ordered(entries: Iterable<BrowserDownload>): BrowserDownload[] {
  return [...entries].sort((a, b) => b.at - a.at || b.id.localeCompare(a.id));
}

function onDownload({ payload, server }: ServerEvent<BrowserDownload>) {
  if (server !== LOCAL) return;
  pending?.set(payload.id, payload);
  downloads = ordered([payload, ...downloads.filter((entry) => entry.id !== payload.id)]);
  if (payload.state === "saved" || payload.state === "failed") notices.set(payload.sessionId, payload);
  notify();
}

function start() {
  return listening ??= listen("browser_download", onDownload).catch((error: unknown) => {
    listening = undefined;
    throw error;
  });
}

export async function refreshBrowserDownloads() {
  await start();
  const updates = new Map<string, BrowserDownload | null>();
  pending = updates;
  try {
    const snapshot = await invoke<BrowserDownload[]>("browser_downloads");
    if (pending !== updates) return;
    const merged = new Map(snapshot.map((entry) => [entry.id, entry]));
    for (const [id, entry] of updates) {
      if (entry) merged.set(id, entry);
      else merged.delete(id);
    }
    downloads = ordered(merged.values());
    notify();
  } finally {
    if (pending === updates) pending = null;
  }
}

export function useBrowserDownloads() {
  useEffect(() => { void start().catch(() => undefined); }, []);
  return useSyncExternalStore(subscribe, () => downloads);
}

export function useDownloadNotice(sessionId: string) {
  return useSyncExternalStore(subscribe, () => notices.get(sessionId));
}

export function dismissDownloadNotice(sessionId: string) {
  notices.delete(sessionId);
  notify();
}

export function cancelBrowserDownload(sessionId: string, id: string) {
  return invoke<void>("browser_cancel_download", { sessionId, id });
}

export async function browserDownloadAction(action: DownloadAction) {
  await invoke<void>("browser_download_action", { action });
  if (action.kind === "remove") {
    pending?.set(action.id, null);
    downloads = downloads.filter((entry) => entry.id !== action.id);
    notify();
  }
}
