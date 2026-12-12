import { createContext, type RefObject } from "react";
import type { MessageReaction } from "@/lib/messageReactions";
import type { Atom, AtomPresence } from "./types";

export const AtomConversation = createContext<{
  editor: RefObject<HTMLDivElement | null>;
  sessionId: string;
  look: string;
  presence: AtomPresence;
  reactions?: Atom["reactions"];
  react?: (messageId: string, emoji: MessageReaction, on: boolean) => Promise<void>;
} | null>(null);
