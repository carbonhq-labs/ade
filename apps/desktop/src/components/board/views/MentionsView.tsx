import { useId, useMemo, useState } from "react";
import { AtSign } from "lucide-react";
import type { BoardChannel, BoardPost } from "@/lib/board/types";
import { BoardListRow, BoardViewEmpty, type AtomLooks } from "./BoardViewParts";

type MentionsViewProps = {
  posts: readonly BoardPost[];
  channels?: readonly BoardChannel[];
  atomLooks?: AtomLooks;
  selectedThreadId?: string;
  unreadCount?: number;
  onOpenThread: (id: string) => void;
};

/// Reply mentions open their root thread while the list still shows the reply.
export function MentionsView({ posts, channels, atomLooks, selectedThreadId, unreadCount, onOpenThread }: MentionsViewProps) {
  const heading = useId();
  const [openedPostId, setOpenedPostId] = useState<string>();
  const newestFirst = useMemo(() => [...posts].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)), [posts]);
  const byChannel = useMemo(() => new Map(channels?.map(channel => [channel.path, channel])), [channels]);
  const count = unreadCount ?? posts.reduce((total, post) => total + Number(post.unread), 0);
  const inSelectedThread = newestFirst.filter(post => (post.re ?? post.id) === selectedThreadId);
  const selectedPost = inSelectedThread.find(post => post.id === openedPostId) ?? inSelectedThread[0];

  return (
    <section className="board-view board-inbox" aria-labelledby={heading}>
      <div className="board-view-heading board-inbox-heading">
        <h1 id={heading}>Mentions</h1>
        {count > 0 && <span className="board-view-count" aria-label={`${count} unread`}>{count}</span>}
      </div>
      <div className="board-view-scroll">
        {newestFirst.length ? (
          <ul className="board-view-list">
            {newestFirst.map(post => (
              <BoardListRow
                key={post.id}
                post={post}
                selected={post.id === selectedPost?.id}
                channel={byChannel.get(post.channel)}
                atomLooks={atomLooks}
                onOpen={() => {
                  setOpenedPostId(post.id);
                  onOpenThread(post.re ?? post.id);
                }}
              />
            ))}
          </ul>
        ) : (
          <BoardViewEmpty Icon={AtSign} title="No mentions yet">
            Posts that mention you will appear here.
          </BoardViewEmpty>
        )}
      </div>
    </section>
  );
}
