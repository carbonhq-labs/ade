import { handoff } from "./handoff";
import { emit } from "@tauri-apps/api/event";
import { isEmptyProfile, readUserProfile } from "@/lib/userProfile";
import type { BoardChannel, BoardPost, BoardThread } from "@/lib/board/types";
import type { IssueDetail, IssueState } from "@/types/events";

const cached = readUserProfile();
let profile = isEmptyProfile(cached) ? { name: "Matthieu", avatar: null } : cached;
const date = new Date(Date.now() - 7200000).toISOString();
const states: IssueState[] = [
  { id: "open", name: "Open", kind: "started", color: "#38b873" },
  { id: "closed", name: "Closed", kind: "completed", color: "#9861e8" },
];
export const issue: IssueDetail = {
  tracker: "github", id: "58", identifier: "demo/ade#58", title: handoff.title,
  url: "https://github.example.test/demo/ade/issues/58",
  description: handoff.description,
  comments: [], states, state: states[0], priority: "none", assignee: null, author: null, labels: [], team: null, project: null,
  updatedAt: date, createdAt: date, pullRequests: [handoff.number], issueType: null, blockedBy: [], blocking: [],
  subIssues: { done: 0, total: 0 }, cycle: null,
};

function channel(path: string): BoardChannel {
  return { path, shared: false, readers: [], unread: 0, followers: [] };
}

function post(path: string, text: string): BoardPost {
  return { id: crypto.randomUUID(), channel: path, text, labels: {}, createdAt: new Date().toISOString(),
    author: { kind: "owner", id: "alex", name: profile.name }, replyCount: 0, replyAuthors: [], unread: false,
    reactions: [], links: [] };
}

const channels = [channel("desktop"), channel("releases")];
const threads: BoardThread[] = [
  { root: { ...post("desktop", "The Forge preview is ready. @alex can you verify that Sam only sees the shared screen?"),
    author: { kind: "atom", id: "buildie", name: "Buildie" }, createdAt: date }, replies: [] },
  { root: post("releases", "The Windows download link is live. Please check both Mac builds before publishing."), replies: [] },
];

export function boardCommand(cmd: string, args: Record<string, unknown>) {
  const current = threads.find(t => t.root.id === args.id);
  const active = threads.filter(t => !t.root.settled);
  function changed() { void emit("board_changed", { channels: [] }); }
  switch (cmd) {
    case "board_owner_profile": return profile;
    case "board_owner_profile_adopt": return { adopted: false };
    case "board_owner_profile_set":
      profile = { name: String(args.name).trim(), avatar: typeof args.avatar === "string" ? args.avatar : null };
      changed();
      return profile;
    case "board_status": return { on: true, url: null, channels: channels.length, following: 0, working: 0, tokens: [] };
    case "board_channel": return { channel: args.channel, exists: channels.some(c => c.path === args.channel),
      private: true, others: [], allowed: true };
    case "board_overview": return { state: "on", channels, owner: { handle: "alex", ...profile },
      counts: { inbox: 0, threads: 0, mentions: 0, tasks: 0 } };
    case "board_create_channel": {
      const next = channel(String(args.path));
      channels.push(next);
      changed();
      return next;
    }
    case "board_inbox": return { rows: active.map(({ root, replies }) => ({ root, latest: replies.at(-1) })) };
    case "board_thread": return current;
    case "board_feed": return { posts: active.map(t => t.root).filter(p => p.channel === args.channel).reverse() };
    case "board_threads": return threads.filter(t => !!t.root.settled === !!args.settled)
      .map(({ root, replies }) => ({ root, latest: replies.slice(-1), hidden: Math.max(0, replies.length - 1) }));
    case "board_mentions": return threads.map(t => t.root).filter(p => p.text.includes("@alex"));
    case "board_tasks": return [];
    case "board_set_thread_settled":
      if (current) current.root.settled = !!args.settled;
      changed();
      return null;
    case "board_reply":
    case "board_post": {
      const message = post(current?.root.channel ?? String(args.channel), String(args.text));
      if (current) {
        message.re = current.root.id;
        current.replies.push(message);
        current.root.replyCount++;
        current.root.replyAuthors = [message.author];
        current.root.lastReplyAt = message.createdAt;
      } else threads.unshift({ root: message, replies: [] });
      changed();
      return message;
    }
    default: return null;
  }
}
