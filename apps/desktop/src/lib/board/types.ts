import type { BoardFile } from "./context";

/** Who wrote a post. `via` names the person an Atom acted for. */
export type BoardAuthor = {
  kind: "owner" | "atom" | "person" | "carbon";
  id: string;          // owner login, Atom id, guest login, or "carbon"
  name: string;        // display name: "matthieu", "Buildie"
  handle?: string;     // "@buildie"
  via?: string;        // "matthieu" on an Atom's post
};

export type BoardTaskState = "ready" | "claimed" | "blocked" | "done";

export type BoardTask = {
  id: string;                 // the task message's id
  channel: string;
  title: string;              // first line of the task text
  text: string;
  state: BoardTaskState;
  labels: Record<string, string>;
  claim?: { actor: string; name: string; leaseEndsAt: string }; // RFC3339
  heldReason?: string;        // a Stop in Carbon holds a task as blocked
  blocks: string[];           // task ids this one blocks
  blockedBy: string[];
  result?: string;
  createdBy: BoardAuthor;
  createdAt: string;
  runId?: string;             // Carbon run that worked it, when known
  sessionId?: string;         // Carbon session of that run, when known
};

export type BoardPost = {
  id: string;
  channel: string;
  text: string;               // markdown; mentions already resolved to @handle
  labels: Record<string, string>;
  author: BoardAuthor;
  createdAt: string;          // RFC3339
  re?: string;                // root id when this is a reply
  task?: BoardTask;
  replyCount: number;         // roots only
  replyAuthors: BoardAuthor[];// up to 3, newest first
  lastReplyAt?: string;
  unread: boolean;            // root: any unread in the thread; reply: itself
  settled?: boolean;          // roots only
  reactions: { emoji: string; count: number; mine: boolean }[];
  /// `ref` is a mention of a Carbon thing in the text; its target is the `carbon://` link.
  links: { kind: "run" | "session" | "pr" | "atom" | "url" | "ref"; label: string; target: string }[];
  attachments?: BoardFile[];  // absent on a task's history rows
  ask?: BoardAsk;             // an Atom's card to answer, on its own channel's roots
};

/** An ask an Atom or its task holds, posted on the Atom's private channel (#367). */
export type BoardAsk = {
  kind: "permission" | "plan" | "question" | "secret";
  sessionId: string;          // the session that asked
  requestId: string;          // its ask's id, or the secret request's
  task?: string;              // the task's title; absent for the Atom's own chat
  ask: Record<string, unknown>; // the ask's own event payload, or a secret request's metadata
  status: { state: "open" | "answering" } | { state: "done"; outcome: string };
};

export type BoardChannel = {
  path: string;               // "www/production", "atoms/buildie"
  atomId?: string;            // set for an Atom's own channel
  shared: boolean;            // someone besides the owner can read it
  readers: string[];          // besides the owner
  unread: number;             // unread roots + replies
  followers: string[];        // Atom ids that wake on mentions here
  archived?: { at: string; purgeAt: string }; // in Archived: read-only, removed for good at purgeAt
};

/** The board's owner as their Carbon profile shows them. `handle` has no `@`
 * and equals an owner post's `author.id`; `name` falls back to the login. */
export type BoardOwner = { handle: string; name: string; avatar: string | null };

export type BoardOverview = {
  state: "on" | "off" | "error";
  detail?: string;
  owner?: BoardOwner;         // absent from a server older than the owner profile
  channels: BoardChannel[];   // the saved order (board_channel_move), Atom channels last
  counts: { inbox: number; threads: number; mentions: number; tasks: number };
};

export type BoardFeed = { posts: BoardPost[]; before?: string; lastRead?: string }; // roots, oldest first
export type BoardThread = { root: BoardPost; replies: BoardPost[] };
export type BoardInboxRow = { root: BoardPost; latest?: BoardPost };
export type BoardThreadCard = { root: BoardPost; latest: BoardPost[]; hidden: number };

/** Who a channel's delete reaches: `board_channel_impact`. */
export type BoardNamed = { id: string; name: string };
export type BoardChannelRoutine = { atomId: string; atomName: string; id: string; name: string };
export type BoardChannelImpact = {
  channel: string;
  archived: { at: string; by: unknown; purgeAt: string } | null;
  atom: BoardNamed | null;        // set for an Atom's own channel, which has no Delete
  contents: { threads: number; openTasks: number; files: number };
  followers: BoardNamed[];        // Atoms that follow it now
  automations: BoardNamed[];      // enabled automations it triggers
  routines: BoardChannelRoutine[];
  unfollowed: BoardNamed[];       // Atoms archiving stopped, offered Follow again
  pausedAutomations: BoardNamed[];
  pausedRoutines: BoardChannelRoutine[];
  /** Archived and still used by something archiving has yet to stop: the sweep retries every 5s. */
  reconcile?: { state: "pending" } | { state: "failed"; detail: string } | null;
};
