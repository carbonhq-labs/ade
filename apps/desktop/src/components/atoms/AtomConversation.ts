import { createContext, useMemo, useRef, type RefObject } from "react";
import type { MessageReaction } from "@/lib/messageReactions";
import type { Atom, AtomPresence } from "./types";

export const AtomConversation = createContext<{
  editor: RefObject<HTMLDivElement | null>;
  sessionId: string;
  look: string;
  name?: string;
  presence: AtomPresence;
  reactions?: Atom["reactions"];
  react?: (messageId: string, emoji: MessageReaction, on: boolean) => Promise<void>;
} | null>(null);

export function useAtomConversation(atom: Atom | undefined, presence: AtomPresence,
  act: <T>(command: string, args: Record<string, unknown>) => Promise<T>) {
  const editor = useRef<HTMLDivElement>(null);
  return useMemo(() => {
    if (!atom) return null;
    const { id, sessionId, look, reactions } = atom;
    const react = (messageId: string, emoji: MessageReaction, on: boolean) =>
      act<void>("atom_react", { id, sessionId, messageId, emoji, on });
    return { editor, sessionId, name: atom.name, look, presence, reactions, react };
  }, [act, atom, presence]);
}
