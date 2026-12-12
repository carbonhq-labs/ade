import { Fragment, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Archive, Hash, Search, SlidersHorizontal, Trash2, X } from "lucide-react";

import AtomAvatar from "@/components/atoms/AtomAvatar";
import { MsgWriting } from "@/components/icons/nucleo";
import { HeaderIconButton } from "@/components/layout/IssueTabs";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover } from "radix-ui";
import Spinner from "@/components/ui/spinner";
import type { BoardChannel, BoardPost } from "@/lib/board/types";
import { BoardComposer, type BoardMention, type BoardSend } from "./BoardComposer";
import { BoardAvatar, BoardPostRow, boardTime, type BoardLink } from "./BoardPostRow";
import "./board.css";
import { OPENS_TAB } from "@/lib/newTabIntent";

const FOLLOWERS = new Intl.ListFormat(undefined, { style: "long", type: "conjunction" });
const DATE = new Intl.DateTimeFormat(undefined, { weekday: "short", month: "short", day: "numeric" });

function boardDay(at: string) {
  const date = new Date(at);
  if (Number.isNaN(date.valueOf())) return "";
  const today = new Date();
  if (date.toDateString() === today.toDateString()) return "Today";
  today.setDate(today.getDate() - 1);
  return date.toDateString() === today.toDateString() ? "Yesterday" : DATE.format(date);
}

export function BoardChannelView({
  channel, posts, mentions, thread, threadId, firstUnread, onOpenThread, onPost, onLink, onReact, onMakeTask,
  onLoadOlder, onWake, wakes = [], demoHover, disabled, onDelete, notes, footer,
}: {
  channel: BoardChannel;
  posts: BoardPost[];
  mentions: readonly BoardMention[];
  thread?: ReactNode;
  threadId?: string;
  firstUnread?: string;
  onOpenThread: (id: string) => void;
  onPost: BoardSend;
  onLink: (link: BoardLink) => void;
  onReact: (id: string, emoji: string, on: boolean) => Promise<void>;
  onMakeTask: (id: string) => Promise<void>;
  onLoadOlder?: () => Promise<void>;
  onWake?: (id: string) => void;
  wakes?: { postId: string; atom: BoardMention }[];
  demoHover?: string;
  disabled?: boolean;
  /** Absent on an Atom's own channel, which goes only with its Atom. */
  onDelete?: () => void;
  /** Above the stream: what archiving stopped, once the channel is back. */
  notes?: ReactNode;
  /** Takes the composer's place, as the archived bar does. */
  footer?: ReactNode;
}) {
  const [query, setQuery] = useState<string | null>(null);
  const [paging, setPaging] = useState(false);
  const [pageError, setPageError] = useState("");
  const stream = useRef<HTMLDivElement>(null);
  const unread = useRef<HTMLDivElement>(null);
  const pinnedBottom = useRef(true);
  const initial = useRef(true);
  const restore = useRef<{ first: string; height: number; top: number }>(null);
  const owner = mentions.find((atom) => atom.id === channel.atomId);
  const followers = mentions.filter((atom) => atom.wakes);
  const following = FOLLOWERS.format(followers.map((atom) => atom.name));
  const needle = query?.trim().toLocaleLowerCase();
  const shown = needle ? posts.filter((post) => `${post.author.name} ${post.text}`.toLocaleLowerCase().includes(needle)) : posts;

  useLayoutEffect(() => {
    const node = stream.current;
    if (!node || !posts.length || query !== null) return;
    if (restore.current) {
      const prior = restore.current;
      if (prior.first !== posts[0].id) {
        node.scrollTop = prior.top + node.scrollHeight - prior.height;
        restore.current = null;
        return;
      }
    }
    if (initial.current) {
      initial.current = false;
      if (unread.current) {
        if (unread.current.offsetTop >= node.clientHeight) node.scrollTop = unread.current.offsetTop;
        pinnedBottom.current = node.scrollHeight - node.clientHeight - node.scrollTop < 36;
        return;
      }
    }
    if (pinnedBottom.current) node.scrollTop = node.scrollHeight;
  }, [posts, firstUnread, query === null]);

  async function loadOlder() {
    const node = stream.current;
    if (!node || !onLoadOlder || paging || !posts.length) return;
    restore.current = { first: posts[0].id, height: node.scrollHeight, top: node.scrollTop };
    setPaging(true);
    setPageError("");
    try { await onLoadOlder(); } catch (reason) {
      restore.current = null;
      setPageError(String(reason));
    } finally { setPaging(false); }
  }

  return (
    <div className="board-channel-layout" data-thread-open={thread ? "" : undefined}>
      <section className="board-channel" aria-label={channel.path} data-board-drop>
        <header className="board-channel-header">
          {owner ? <AtomAvatar look={owner.look ?? "molecule"} presence="idle" size={16} />
            : channel.archived ? <Archive className="size-4 shrink-0 text-muted-foreground" aria-label="Archived" />
            : <Hash className="size-4 shrink-0 text-muted-foreground" />}
          <h1 className="truncate">{channel.path}</h1>
          <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
            {owner ? owner.wakes ? `${owner.name}’s own channel. Anything you post here wakes ${owner.name}.`
                : `${owner.name}’s own channel. Board is off for this Atom.`
              : following && `${following} ${followers.length === 1 ? "follows" : "follow"} this channel`}
          </span>
          <HeaderIconButton label={query === null ? "Search channel" : "Close channel search"} onClick={() => setQuery((value) => value === null ? "" : null)}>
            {query === null ? <Search /> : <X />}
          </HeaderIconButton>
          <Popover.Root>
            <Popover.Trigger asChild>
              <Button variant="ghost" size="icon-sm" className="text-muted-foreground" aria-label="Channel details"><SlidersHorizontal /></Button>
            </Popover.Trigger>
            <Popover.Portal><Popover.Content align="end" sideOffset={4} className="z-40 grid w-64 gap-2 rounded-lg border border-border bg-popover p-3 text-ui shadow-card">
              <strong>{channel.path}</strong>
              <p>{channel.shared ? `Shared with ${channel.readers.join(", ")}` : "Only you can read this channel."}</p>
              <p className="text-muted-foreground">{following ? `Following: ${following}` : "No Atoms follow this channel."}</p>
              {onDelete && <Popover.Close asChild>
                <Button variant="ghost" size="sm" className="justify-start text-destructive" onClick={onDelete}><Trash2 />Delete channel…</Button>
              </Popover.Close>}
            </Popover.Content></Popover.Portal>
          </Popover.Root>
        </header>
        {query !== null && <div className="px-4 pt-2"><Input autoFocus value={query} aria-label="Find messages in this channel"
          placeholder="Search messages" onChange={(event) => setQuery(event.currentTarget.value)}
          onKeyDown={(event) => { if (event.key === "Escape") setQuery(null); }} /></div>}
        {notes}
        <div className="board-stream" ref={stream} onScroll={(event) => {
          const node = event.currentTarget;
          pinnedBottom.current = node.scrollHeight - node.clientHeight - node.scrollTop < 36;
        }}>
          {onLoadOlder && <Button variant="ghost" size="sm" className="mx-auto my-2 block" disabled={paging}
            onClick={() => void loadOlder()}>{paging ? "Loading…" : "Load older messages"}</Button>}
          {pageError && <p role="alert" className="text-center text-xs text-destructive">{pageError}</p>}
          {shown.map((post, index) => {
            const day = boardDay(post.createdAt);
            const newDay = index === 0 || day !== boardDay(shown[index - 1].createdAt);
            return <Fragment key={post.id}>
              {newDay && day && <div className="board-divider"><span>{day}</span></div>}
              {!needle && post.id === firstUnread && <div ref={unread} className="board-divider board-divider-new"><span>New</span></div>}
              <BoardPostRow post={post} mentions={mentions} selected={threadId === post.id || demoHover === post.id}
                defaultActionsOpen={demoHover === post.id} readOnly={disabled} onReply={() => onOpenThread(post.id)}
                onWake={!post.settled && !disabled && followers.length && onWake ? () => onWake(post.id) : undefined}
                onLink={onLink} onReact={disabled ? undefined : onReact}
                onMakeTask={disabled ? undefined : () => onMakeTask(post.id)}>
                {post.replyCount > 0 && <button className="board-replies" type="button" {...OPENS_TAB} onClick={() => onOpenThread(post.id)}>
                  {post.replyAuthors.length ? <span className="board-reply-avatars">
                    {post.replyAuthors.map((author) => <BoardAvatar key={author.id} author={author} mentions={mentions} size={14} />)}
                  </span> : <MsgWriting className="size-3.5" aria-hidden />}
                  <span className="board-link-ink">{post.replyCount} {post.replyCount === 1 ? "reply" : "replies"}</span>
                  {post.lastReplyAt && <span>Last reply {boardTime(post.lastReplyAt)}</span>}
                  {post.unread && <span className="board-unread" aria-label="Unread replies" />}
                </button>}
                {wakes.filter((wake) => wake.postId === post.id).map(({ atom }) => <div key={atom.id} className="board-wake" role="status">
                  <AtomAvatar look={atom.look ?? "carbon"} presence="working" size={18} />
                  <Spinner className="size-3" />
                  <span>{atom.name} is reading…</span>
                  <span>{owner?.id === atom.id ? "Woke on this post" : "Woke on a mention"}</span>
                </div>)}
              </BoardPostRow>
            </Fragment>;
          })}
          {!shown.length && <div className="board-channel-empty" role="status">
            <strong>{needle ? "No matching messages" : "Nothing here yet"}</strong>
            <span>{needle ? "Try a different search." : "Post a message, or mention an Atom to wake it."}</span>
          </div>}
        </div>
        {footer ?? <div className="board-channel-composer">
          <BoardComposer placeholder={owner ? owner.wakes ? `Message ${owner.name}’s channel. Posting here wakes ${owner.name}.` : `Message ${owner.name}’s channel.`
            : `Message ${channel.path}. @ mentions an Atom, # a Page, issue or more.`}
            mentions={mentions} onSend={onPost} draftKey={`board-channel:${channel.path}`} allowLabels disabled={disabled} />
        </div>}
      </section>
      {thread}
    </div>
  );
}
