import { useSyncExternalStore } from "react";
import { channel } from "@/lib/channel";

const quotes = new Map<string, string>();
const changed = channel<void>();

export function setAtomReply(sessionId: string, text: string | null) {
  if (text) quotes.set(sessionId, text);
  else quotes.delete(sessionId);
  changed.emit();
}

export function readAtomReply(sessionId: string | null) {
  return sessionId ? quotes.get(sessionId) ?? null : null;
}

export function useAtomReply(sessionId: string | null) {
  return useSyncExternalStore(changed.subscribe, () => readAtomReply(sessionId));
}
