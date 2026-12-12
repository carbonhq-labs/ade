import { useEffect, useRef, type ComponentType, type ReactNode, type SVGProps } from "react";
import { Check, CircleDashed, Hash, LoaderCircle, OctagonPause, Users } from "lucide-react";
import AtomGlyph from "@/components/atoms/AtomGlyph";
import { ATOM_COLORS, atomColor, atomLook } from "@/components/atoms/looks";
import { XmarkOutline12 } from "@/components/icons/nucleo";
import { MagnifierOutline18 } from "@/components/icons/nucleo/MagnifierOutline18";
import { MsgWriting } from "@/components/icons/nucleo/MsgWriting";
import { Button } from "@/components/ui/button";
import { Kbd, KbdGroup } from "@/components/ui/kbd";
import { messageTime, relativeTime } from "@/lib/format";
import { IS_MAC } from "@/lib/platform";
import { BoardOwnerAvatar, useBoardOwner } from "@/components/board/BoardOwner";
import type { BoardAuthor, BoardChannel, BoardPost, BoardTaskState } from "@/lib/board/types";
import "./boardViews.css";
import { OPENS_TAB } from "@/lib/newTabIntent";

export type BoardIcon = ComponentType<SVGProps<SVGSVGElement>>;
export type AtomLooks = Readonly<Record<string, string>>;

const taskStates = {
  ready: { label: "Ready", Icon: CircleDashed, color: "text-muted-foreground" },
  claimed: { label: "Claimed", Icon: LoaderCircle, color: "text-(--accent-mention)" },
  blocked: { label: "Blocked", Icon: OctagonPause, color: "text-destructive" },
  done: { label: "Done", Icon: Check, color: "board-view-positive" },
} satisfies Record<BoardTaskState, { label: string; Icon: BoardIcon; color: string }>;

/// A row uses the first nonblank line, so a multiline post has a compact title.
export function postTitle(post: BoardPost) {
  return post.task?.title || post.labels.title || post.text.trim().split(/\r?\n/, 1)[0].replace(/^#+\s+/, "") || "Untitled post";
}

function BoardAtomMark({ look = "carbon", size }: { look?: string; size: number }) {
  const tint = atomColor(look);
  return (
    <span className="relative grid shrink-0 place-content-center" style={{ width: size, height: size }} aria-hidden="true">
      <AtomGlyph model={atomLook(look)} color={tint && ATOM_COLORS[tint]} size={Math.round(size * 1.25)} />
    </span>
  );
}

function BoardViewAvatar({ author, atomLooks, size }: {
  author: BoardAuthor;
  atomLooks?: AtomLooks;
  size: number;
}) {
  const owner = useBoardOwner();
  if (author.kind === "owner" && owner) return <BoardOwnerAvatar owner={owner} size={size} />;
  if (author.kind === "atom" || author.kind === "carbon") {
    return <BoardAtomMark look={atomLooks?.[author.id]} size={size} />;
  }
  return (
    <span
      aria-hidden="true"
      className="grid shrink-0 place-items-center rounded-full bg-slate-600 font-semibold text-white dark:bg-slate-500"
      style={{ width: size, height: size, fontSize: Math.round(size / 2) }}
    >
      {Array.from(author.name.trim())[0]?.toLocaleUpperCase() ?? "?"}
    </span>
  );
}

/// Channel marks keep the Atom's look where the roster can resolve it.
export function BoardViewChannelIcon({ path, channel, atomLooks, size }: {
  path: string;
  channel?: BoardChannel;
  atomLooks?: AtomLooks;
  size: number;
}) {
  const atomId = channel?.atomId;
  if (atomId || path.startsWith("atoms/")) {
    return <BoardAtomMark look={atomId ? atomLooks?.[atomId] : undefined} size={size} />;
  }
  return <Hash aria-hidden="true" size={size} className="shrink-0 text-muted-foreground" />;
}

/// Threads and Inbox keep their search field in the same visual language.
export function BoardViewSearch({ value, onChange, label, showShortcut = false, autoFocus = false, onEscape }: {
  value: string;
  onChange: (value: string) => void;
  label: string;
  showShortcut?: boolean;
  autoFocus?: boolean;
  onEscape?: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!showShortcut) return;
    function selectSearch(event: KeyboardEvent) {
      const input = inputRef.current;
      if (event.defaultPrevented || (IS_MAC ? !event.metaKey : !event.ctrlKey) ||
          !event.shiftKey || event.altKey || event.code !== "KeyF" ||
          !input?.getClientRects().length || input.closest("[inert], [aria-hidden=true]")) return;
      event.preventDefault();
      input.select();
    }
    window.addEventListener("keydown", selectSearch);
    return () => window.removeEventListener("keydown", selectSearch);
  }, [showShortcut]);

  return (
    <div className="board-view-search group">
      <MagnifierOutline18 aria-hidden="true" className="size-4 shrink-0" />
      <input
        ref={inputRef}
        type="search"
        aria-label={label}
        aria-keyshortcuts={showShortcut ? (IS_MAC ? "Meta+Shift+F" : "Control+Shift+F") : undefined}
        placeholder={label}
        value={value}
        autoFocus={autoFocus}
        onChange={(event) => onChange(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || (!value && !onEscape)) return;
          event.preventDefault();
          event.stopPropagation();
          if (value) onChange("");
          else onEscape?.();
        }}
      />
      {value ? (
        <Button type="button" size="icon-xs" variant="ghost" aria-label="Clear search" onClick={() => {
          onChange("");
          inputRef.current?.focus();
        }}>
          <XmarkOutline12 aria-hidden="true" />
        </Button>
      ) : showShortcut && (
        <KbdGroup aria-hidden="true" className="gap-0.5 group-focus-within:invisible">
          <Kbd>{IS_MAC ? "⌘" : "Ctrl"}</Kbd><Kbd>⇧</Kbd><Kbd>F</Kbd>
        </KbdGroup>
      )}
    </div>
  );
}

/// Inbox and mentions share a 24px line for the title and all trailing marks.
export function BoardListRow({ post, activityAt = post.createdAt, selected, channel, atomLooks, onOpen }: {
  post: BoardPost;
  activityAt?: string;
  selected: boolean;
  channel?: BoardChannel;
  atomLooks?: AtomLooks;
  onOpen: () => void;
}) {
  const title = postTitle(post);
  const { author } = post;
  const exactTime = messageTime(activityAt);
  const task = post.task && taskStates[post.task.state];

  return (
    <li>
      <button
        type="button"
        {...OPENS_TAB}
        aria-current={selected || undefined}
        onClick={onOpen}
        className="board-view-row"
      >
        <span className="board-view-dot" data-unread={post.unread} aria-hidden="true" />
        {post.unread && <span className="sr-only">Unread.</span>}
        <BoardViewAvatar author={author} atomLooks={atomLooks} size={20} />
        <span className="sr-only">{author.name}.</span>
        <span className="board-view-row-summary">
          <span title={title} className="board-view-row-title">{title}</span>
          {task && (
            <span className="board-view-chip" title={task.label}>
              <task.Icon aria-hidden="true" className={task.color} size={12} /><span>{task.label}</span>
            </span>
          )}
          {Object.entries(post.labels).map(([key, value]) => (
            <span className="board-view-chip" key={key} title={`${key}=${value}`}>
              <span><span className="text-muted-foreground">{key}=</span>{value}</span>
            </span>
          ))}
        </span>
        <time className="board-view-row-time" dateTime={activityAt} aria-label={exactTime} title={exactTime}>
          {relativeTime(activityAt)}
        </time>
        <span className="board-view-row-details">
          <BoardViewChannelIcon path={post.channel} channel={channel} atomLooks={atomLooks} size={12} />
          <span className="truncate" title={post.channel}>{post.channel}</span>
          {channel?.shared && <Users aria-label="Shared channel" role="img" size={12} className="shrink-0" />}
          {post.labels.kind === "handoff" && (
            <span className="truncate">· handoff from {author.name}</span>
          )}
          {post.replyCount > 0 && (
            <span className="inline-flex shrink-0 items-center gap-1">
              <span aria-hidden="true">·</span>
              <MsgWriting aria-hidden="true" className="size-3" />
              <span aria-label={`${post.replyCount} ${post.replyCount === 1 ? "reply" : "replies"}`}>{post.replyCount}</span>
            </span>
          )}
        </span>
      </button>
    </li>
  );
}

/// Empty results keep their action beside the reason the list is empty.
export function BoardViewEmpty({ Icon, title, children, action }: {
  Icon: BoardIcon;
  title: string;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="board-view-empty">
      <span className="grid size-9 place-items-center rounded-xl bg-muted text-muted-foreground">
        <Icon aria-hidden="true" className="size-[18px]" />
      </span>
      <h2 className="text-sm font-semibold">{title}</h2>
      <p className="text-[13px] text-muted-foreground">{children}</p>
      {action}
    </div>
  );
}
