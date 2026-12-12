import { expect, it } from "vitest";
import { formatAtomReply } from "@/lib/atomReply";
import type { AgentEvent, AgentEventPayload } from "@/types/events";
import { conversationItems } from "./conversationItems";

function event(seq: number, payload: AgentEventPayload): AgentEvent {
  return { id: String(seq), sessionId: "atom", seq, ts: "", turnId: null, subagent: null, harness: "claude_code", payload };
}

it("indexes shared items once and uses the visible reply and the prompt's working directory", () => {
  const events = [
    event(1, { type: "user_message", text: formatAtomReply("https://old.example.com", "See @src/file.ts"),
      images: [{ path: "/images/demo.png", url: null, mimeType: "image/png" }], issues: [], mcpServers: [],
      baseline: null, queued: false, from: null, cwd: "/project" }),
    event(2, { type: "assistant_text", block: null, text: "See [review](https://github.com/x/y/pull/1) and `src/file.ts`." }),
    event(3, { type: "assistant_text", block: null, text: "Again: [review](https://github.com/x/y/pull/1)." }),
  ];
  expect(conversationItems(events, "/project")).toEqual(expect.arrayContaining([
    { kind: "image", target: "/images/demo.png", label: "demo.png" },
    { kind: "file", target: "/project/src/file.ts", label: "file.ts" },
    { kind: "link", target: "https://github.com/x/y/pull/1", label: "review" },
  ]));
  expect(conversationItems(events, "/project")).toHaveLength(3);
});

it("omits superseded turns", () => {
  const events = [
    event(1, { type: "assistant_text", block: null, text: "https://old.example.com" }),
    event(2, { type: "assistant_text", block: null, text: "https://new.example.com" }),
    event(3, { type: "turn_replayed", promptEventId: "1", replacementEventId: "2" }),
  ];
  expect(conversationItems(events, "/project").map(item => item.target)).toEqual(["https://new.example.com"]);
});

it("recognizes an absolute file path at the start of a message", () => {
  const events = [event(1, { type: "assistant_text", block: null, text: "/Users/me/report.pdf is ready." })];
  expect(conversationItems(events, "/project")).toEqual([{ kind: "file", target: "/Users/me/report.pdf", label: "report.pdf" }]);
});
