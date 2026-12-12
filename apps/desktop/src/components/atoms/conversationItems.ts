import { parseAtomReply } from "@/lib/atomReply";
import { absolutePath, isFilePath, isRelativePath, splitLocator } from "@/lib/filePath";
import { basename } from "@/lib/format";
import { highlightSegments, withPaths } from "@/lib/highlight";
import { activeMessageEvents } from "@/lib/messageEdit";
import { sessionMedia } from "@/lib/transcript";
import type { AgentEvent } from "@/types/events";

export type ConversationItem = { kind: "file" | "link" | "image" | "video"; target: string; label: string; line?: number };

export function conversationItems(events: AgentEvent[], folder: string): ConversationItem[] {
  const active = activeMessageEvents(events);
  const items = new Map<string, ConversationItem>();
  for (const media of sessionMedia(active)) {
    const target = "video" in media ? media.video : media.image.path || media.image.url;
    if (!target) continue;
    const label = "video" in media || media.image.path ? basename(target) : "Image";
    items.set(target, { kind: "video" in media ? "video" : "image", target, label });
  }
  for (let i = active.length - 1; i >= 0; i--) {
    const { payload, subagent } = active[i];
    if (subagent) continue;
    const text = payload.type === "user_message" ? (parseAtomReply(payload.text)?.message ?? payload.text)
      : payload.type === "assistant_text" ? payload.text : payload.type === "turn_completed" ? payload.finalText : null;
    if (!text) continue;
    const cwd = payload.type === "user_message" ? payload.cwd ?? folder : folder;
    for (const part of withPaths(highlightSegments(text, { commands: false }))) {
      if ((part.kind === "link" || part.kind === "url") && part.href) {
        if (!items.has(part.href)) items.set(part.href, { kind: "link", label: part.inner ?? part.text, target: part.href });
        continue;
      }
      const raw = part.kind === "mention" ? part.text.slice(1) : part.inner;
      if (!raw || !(part.kind === "mention" || part.kind === "path" || part.kind === "code")) continue;
      const { path, line } = splitLocator(raw);
      if (part.kind === "code" && !isFilePath(path) && !isRelativePath(path)) continue;
      const target = absolutePath(path, cwd);
      if (target && !items.has(target)) items.set(target, { kind: "file", label: basename(path), target, line: part.line ?? line });
    }
  }
  return [...items.values()];
}
