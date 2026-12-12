import { useState, type ReactNode } from "react";
import { Check, CircleAlert, Hash, Undo2, X } from "lucide-react";

import { HeaderIconButton } from "@/components/layout/IssueTabs";
import type { BoardPost, BoardThread } from "@/lib/board/types";
import { invoke, LOCAL } from "@/lib/transport";
import { BoardComposer, type BoardMention } from "./BoardComposer";
import { BoardPostRow, type BoardLink } from "./BoardPostRow";
import "./board.css";

type SetThreadSettled = (id: string, settled: boolean) => Promise<void>;

const setThreadSettled: SetThreadSettled = (id, settled) => invoke("board_set_thread_settled", { id, settled }, LOCAL);

export function BoardThreadPane({ thread, mentions, onReply, onClose, onLink, onReact, onSettle, disabled, archived, title, mentionRequest, error, onRetry, postingNotice }: {
  thread: BoardThread;
  mentions?: readonly BoardMention[];
  onReply: (text: string, alsoPost: boolean, attachments?: string[]) => Promise<void>;
  onClose: () => void;
  onLink?: (link: BoardLink) => void;
  onReact?: (id: string, emoji: string, on: boolean) => Promise<void>;
  onSettle?: SetThreadSettled;
  disabled?: boolean;
  /** The thread's channel sits in Archived: it reads, and nothing in it answers. */
  archived?: boolean;
  title?: string;
  mentionRequest?: { postId: string };
  error?: string | null;
  onRetry?: () => void;
  postingNotice?: ReactNode;
}) {
  const { root, replies } = thread;
  const [settleError, setSettleError] = useState<string | null>(null);
  return (
    <section className="board-thread" aria-label="Thread" data-board-drop>
      <header className="board-thread-header">
        <Hash className="size-3.5 shrink-0" />
        <span className="min-w-0 flex-1 truncate">{root.channel} #{root.id}</span>
        <ThreadSettleButton key={root.id} root={root} disabled={disabled || archived} onError={setSettleError} onSettle={onSettle} />
        <HeaderIconButton label="Close thread" onClick={onClose}><X /></HeaderIconButton>
      </header>
      <div className="board-thread-scroll" key={root.id}>
        <h2>{title || root.task?.title || root.labels.title || root.text.trim().split("\n")[0]?.replace(/^#+\s+/, "") || "Thread"}</h2>
        {!!Object.keys(root.labels).length && <div className="board-chips board-thread-labels">
          {Object.entries(root.labels).map(([key, value]) => <span className="board-chip" key={key}>{key}={value}</span>)}
        </div>}
        <BoardPostRow post={root} mentions={mentions} onLink={onLink} onReact={archived ? undefined : onReact} />
        {replies.map((reply) => <BoardPostRow key={reply.id} post={reply} mentions={mentions} onLink={onLink} onReact={archived ? undefined : onReact}
          selected={reply.unread} />)}
        {error && <div className="board-thread-error" role="alert">
          <CircleAlert className="size-4 shrink-0" />
          <span>{error}</span>
          {onRetry && <button type="button" className="ml-auto underline" onClick={onRetry}>Retry</button>}
        </div>}
        {!archived && postingNotice}
        {settleError && <p role="alert" className="text-sm text-destructive">{settleError}</p>}
        {archived ? (
          <p role="status" className="text-sm text-muted-foreground">Archived. This thread reads only.</p>
        ) : root.labels["carbon.ask"] === "secret" ? (
          <p className="mt-3 text-ui text-muted-foreground">This card takes no replies. Provide the secret on the card, or deny it there.</p>
        ) : root.settled ? (
          <p role="status" className="text-sm text-muted-foreground">Thread settled. Unsettle it to reply.</p>
        ) : (
          <ReplyBox root={root.id} channel={root.channel} mentions={mentions} onReply={onReply} disabled={disabled} mentionRequest={mentionRequest} />
        )}
      </div>
    </section>
  );
}

export function ThreadSettleButton({ root, disabled, onError, onSettle = setThreadSettled }: {
  root: Pick<BoardPost, "id" | "labels" | "settled">;
  disabled?: boolean;
  onError: (message: string | null) => void;
  onSettle?: SetThreadSettled;
}) {
  const [pending, setPending] = useState(false);
  if ("carbon.ask" in root.labels) return null;

  async function toggleSettled() {
    setPending(true);
    onError(null);
    try {
      await onSettle(root.id, !root.settled);
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error));
    } finally {
      setPending(false);
    }
  }

  return (
    <HeaderIconButton label={root.settled ? "Unsettle thread" : "Settle thread"} disabled={disabled || pending} onClick={toggleSettled}>
      {root.settled ? <Undo2 /> : <Check />}
    </HeaderIconButton>
  );
}

function ReplyBox({ root, channel, mentions, onReply, disabled, mentionRequest }: Pick<Parameters<typeof BoardThreadPane>[0], "mentions" | "onReply" | "disabled" | "mentionRequest"> & { root: string; channel: string }) {
  const [alsoPost, setAlsoPost] = useState(false);
  return (
    <div className="board-thread-reply">
      <BoardComposer placeholder="Reply…" draftKey={`board-thread:${channel}:${root}`} mentions={mentions} disabled={disabled} mentionRequest={mentionRequest}
        onSend={async (text, _labels, attachments) => { await onReply(text, alsoPost, attachments); setAlsoPost(false); }} />
      <label className="board-also-post">
        <input type="checkbox" checked={alsoPost} disabled={disabled} onChange={(event) => setAlsoPost(event.currentTarget.checked)} />
        Also post to {channel}
      </label>
    </div>
  );
}
