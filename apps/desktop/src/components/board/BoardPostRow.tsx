import { useMemo, useState, type ComponentProps, type ReactNode } from "react";
import { AtSign, GitPullRequest, Link2, MoreHorizontal } from "lucide-react";

import AtomAvatar from "@/components/atoms/AtomAvatar";
import LinkMark from "@/components/browser/LinkMark";
import { Markdown } from "@/components/chat/Markdown";
import MessageReactionPicker from "@/components/chat/MessageReactionPicker";
import { MsgWriting, ClipboardCheckGlyph18, QuickTimerGlyph18 } from "@/components/icons/nucleo";
import { HeaderIconButton } from "@/components/layout/IssueTabs";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { referenceFromAnchor, referenceHref } from "@/lib/board/context";
import { isOwnerMention } from "@/lib/board/owner";
import type { BoardAuthor, BoardPost } from "@/lib/board/types";
import { safeLinkUrl } from "@/lib/linkMark";
import { BOARD_TOOL_ROW } from "@/lib/linkRoute";
import { MESSAGE_REACTIONS, isMessageReaction } from "@/lib/messageReactions";
import { OPENS_TAB } from "@/lib/newTabIntent";
import { openLink } from "@/lib/openLink";
import { cn } from "@/lib/utils";
import type { BoardMention } from "./BoardComposer";
import { BoardAskCard } from "./BoardAskCard";
import { BoardFiles, BoardReferenceChip } from "./BoardFiles";
import { BoardOwnerAvatar, useBoardOwner } from "./BoardOwner";
import "./board.css";

/// A link a post opens: one Board sent, or a plan card's Plan view.
export type BoardLink = BoardPost["links"][number] | { kind: "plan"; label: string; target: string };

const TIMES = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

function reactionCode(name: string) {
  return name === "+1" ? "thumbsup" : name;
}

function reactionGlyph(name: string) {
  const code = reactionCode(name);
  return isMessageReaction(code) ? MESSAGE_REACTIONS[code].glyph : `:${name}:`;
}
const LINK_ICONS = { run: QuickTimerGlyph18, session: MsgWriting, pr: GitPullRequest, atom: MsgWriting, url: Link2, ref: Link2 };

export function boardTime(at: string) {
  const time = new Date(at);
  return Number.isNaN(time.valueOf()) ? "" : TIMES.format(time);
}

export function BoardAvatar({ author, mentions = [], size = 28 }: {
  author: BoardAuthor; mentions?: readonly BoardMention[]; size?: number;
}) {
  const owner = useBoardOwner();
  if (author.kind === "owner" && owner) return <BoardOwnerAvatar owner={owner} size={size} label={owner.name} />;
  if (author.kind === "atom") {
    const look = mentions.find((atom) => atom.id === author.id || atom.handle === author.handle || atom.name === author.name)?.look;
    return <span aria-label={author.name} className="shrink-0"><AtomAvatar look={look ?? "molecule"} presence="idle" size={size} /></span>;
  }
  return <span aria-label={author.name} className="board-person" style={{ width: size, height: size, fontSize: Math.round(size / 2) }}>
    {author.name.slice(0, 1).toLocaleUpperCase()}
  </span>;
}

/// Mentions in the link colour. One naming the owner keeps its `@handle` and
/// gains their avatar. Their display name is a tooltip that focus opens too,
/// and visually hidden text after the handle, so a screen reader hears it.
function mentionText(text: ReactNode): ReactNode {
  if (Array.isArray(text)) return text.map((part, index) => <span key={index}>{mentionText(part)}</span>);
  if (typeof text !== "string") return text;
  return text.split(/(^|\s)(@[\w-]+(?:\/[\w-]+)?)/g).map((part, index) => index % 3 !== 2 ? part
    : <BoardMention key={index} text={part} />);
}

/// Reads the owner itself: the Markdown renderer keeps a drawn block until its
/// text changes, so an owner passed down from outside it would stay stale.
function BoardMention({ text }: { text: string }) {
  const owner = useBoardOwner();
  if (!owner || !isOwnerMention(text, owner)) return <strong className="board-link-ink">{text}</strong>;
  return <Tooltip>
    <TooltipTrigger asChild>
      <strong tabIndex={0} className="board-link-ink board-owner-mention">
        <BoardOwnerAvatar owner={owner} size={14} />{text}<span className="sr-only"> ({owner.name})</span>
      </strong>
    </TooltipTrigger>
    <TooltipContent>{owner.name}</TooltipContent>
  </Tooltip>;
}

type MarkdownComponents = NonNullable<ComponentProps<typeof Markdown>["components"]>;

/// A link in a message, Markdown or bare URL alike: underlined, behind its
/// service's mark or its site's icon, and opened in the Board's Browser.
/// `OPENS_TAB` is what turns ⌘-click and middle-click into a background tab.
/// Anything but `http(s)` draws as its text, so no `javascript:` is clickable.
function BoardAnchor({ href, onLink, children }: { href?: string; onLink?: (link: BoardLink) => void; children?: ReactNode }) {
  const url = safeLinkUrl(href);
  if (!url) return <>{children}</>;
  return <a href={url.href} {...OPENS_TAB} className="board-link" onClick={(event) => {
    event.preventDefault();
    if (onLink) onLink({ kind: "url", label: url.href, target: url.href });
    else openLink(url.href, event);
  }}><LinkMark href={url.href} className="board-link-mark" historySession={BOARD_TOOL_ROW} />{children}</a>;
}

/// A Board message's text as the channel draws it: Markdown, mentions in the
/// link colour, and every link a [BoardAnchor]. Shared by posts and by a task's
/// description, result and history, which are Board messages too.
export function BoardMarkdown({ text, onLink, className }: { text: string; onLink?: (link: BoardLink) => void; className?: string }) {
  const components = useMemo<MarkdownComponents>(() => ({
    p: ({ children: content }) => <p>{mentionText(content)}</p>,
    a: ({ href, children: label }) => {
      // A mention of a Carbon thing draws as a chip that opens it, never as a link out.
      const reference = referenceFromAnchor(href);
      if (!reference) return <BoardAnchor href={href} onLink={onLink}>{label}</BoardAnchor>;
      return <BoardReferenceChip reference={reference} onOpen={onLink && ((ref) => onLink({
        kind: "ref", label: String(ref.id), target: referenceHref({ kind: ref.kind, id: ref.id, link: ref.url }),
      }))}>{label}</BoardReferenceChip>;
    },
  }), [onLink]);
  return <Markdown components={components} className={cn("board-markdown", className)}>{text}</Markdown>;
}

/// A chip under a post. A PR or URL chip is a web link and is drawn as one,
/// underlined behind its mark, only when its target is `http(s)`; one that is
/// not draws as a label nothing can click, since the Board would refuse it.
/// Runs, sessions and Atoms keep their buttons.
function BoardChip({ link, onLink }: { link: BoardPost["links"][number]; onLink?: (link: BoardLink) => void }) {
  const web = link.kind === "url" || link.kind === "pr";
  const url = web ? safeLinkUrl(link.target) : null;
  if (url) {
    return <a href={url.href} {...OPENS_TAB} className="board-chip board-chip-link" onClick={(event) => {
      event.preventDefault();
      if (onLink) onLink({ ...link, target: url.href });
      else openLink(url.href, event);
    }}>
      <LinkMark href={url.href} historySession={BOARD_TOOL_ROW} /><span>{link.label}</span>
    </a>;
  }
  const Icon = LINK_ICONS[link.kind];
  if (web || !onLink) return <span className="board-chip"><Icon />{link.label}</span>;
  return <button type="button" {...OPENS_TAB} className="board-chip" onClick={() => onLink(link)}><Icon />{link.label}</button>;
}

export function BoardPostRow({ post, mentions = [], onLink, onReply, onWake, onMakeTask, onReact, selected, children, defaultActionsOpen, readOnly }: {
  post: BoardPost;
  mentions?: readonly BoardMention[];
  onLink?: (link: BoardLink) => void;
  onReply?: () => void;
  onWake?: () => void;
  onMakeTask?: () => Promise<void>;
  onReact?: (id: string, emoji: string, on: boolean) => Promise<void>;
  selected?: boolean;
  children?: ReactNode;
  defaultActionsOpen?: boolean;
  /** An archived channel: the thread opens to read, never to answer. */
  readOnly?: boolean;
}) {
  const [error, setError] = useState("");
  const [reacting, setReacting] = useState<string | null>(null);
  const [makingTask, setMakingTask] = useState(false);
  const { author } = post;
  const react = async (emoji: string) => {
    if (!onReact || reacting) return;
    setError("");
    setReacting(emoji);
    try {
      await onReact(post.id, emoji, !post.reactions.some((reaction) => reaction.emoji === emoji && reaction.mine));
    } catch (reason) {
      setError(String(reason));
    } finally { setReacting(null); }
  };
  const makeTask = async () => {
    if (!onMakeTask || makingTask) return;
    setError("");
    setMakingTask(true);
    try { await onMakeTask(); } catch (reason) { setError(String(reason)); } finally { setMakingTask(false); }
  };
  return (
    <article aria-label={`Post by ${author.name}`} className={cn("board-post", selected && "board-post-selected")}
      data-actions-open={defaultActionsOpen || undefined}>
      <BoardAvatar author={post.author} mentions={mentions} />
      <div className="board-post-body">
        <div className="board-post-byline">
          <strong>{author.name}</strong>
          {author.via && <span>via {author.via}</span>}
          <time dateTime={post.createdAt}>{boardTime(post.createdAt)}</time>
        </div>
        {/* An open ask draws as the card that answers it; its text is for readers without Carbon. */}
        {post.ask && post.ask.status.state !== "done"
          ? <BoardAskCard postId={post.id} ask={post.ask} onError={(reason) => setError(String(reason))}
            onOpenSession={onLink && ((sessionId) => onLink({ kind: "session", label: post.ask?.task ?? "Task", target: sessionId }))}
            onOpenPlan={onLink && ((sessionId) => onLink({ kind: "plan", label: "Plan", target: sessionId }))} />
          : <BoardMarkdown text={post.text} onLink={onLink} />}
        {!!post.attachments?.length && <BoardFiles files={post.attachments} />}
        {post.links.length > 0 && <div className="board-chips">
          {post.links.map((link, index) => <BoardChip key={index} link={link} onLink={onLink} />)}
        </div>}
        {post.reactions.length > 0 && <div className="board-chips" aria-label="Reactions">
          {post.reactions.map(({ emoji, count, mine }) => (
            <button type="button" key={emoji} className="board-chip" aria-pressed={mine} aria-label={`${emoji} ${count}`}
              disabled={!onReact || !!reacting} onClick={() => void react(emoji)}>{reactionGlyph(emoji)} {count}</button>
          ))}
        </div>}
        {children}
        {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
      </div>
      {(onReact || onReply || onWake || onMakeTask) && <div className="board-post-actions" role="group" aria-label="Message actions">
        {onReact && <MessageReactionPicker
          selected={post.reactions.filter(({ mine }) => mine).map(({ emoji }) => reactionCode(emoji)).filter(isMessageReaction)}
          busy={!!reacting}
          onSelect={(name) => {
            const matches = post.reactions.filter(({ emoji }) => reactionCode(emoji) === name);
            void react(matches.find(({ mine }) => mine)?.emoji ?? matches[0]?.emoji ?? name);
          }}
        />}
        {onReply && <Button type="button" variant="ghost" size="sm" onClick={onReply}><MsgWriting />{post.settled || readOnly ? "Open thread" : "Reply"}</Button>}
        {onWake && <HeaderIconButton label="Wake an Atom" onClick={onWake}><AtSign /></HeaderIconButton>}
        {onMakeTask && !post.task && <HeaderIconButton label="Make a task" onClick={() => void makeTask()} disabled={makingTask}><ClipboardCheckGlyph18 /></HeaderIconButton>}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="ghost" size="icon-xs" aria-label="More message actions"><MoreHorizontal /></Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => {
              setError("");
              if (!navigator.clipboard) {
                setError("The clipboard is unavailable.");
                return;
              }
              void navigator.clipboard.writeText(post.text).catch((reason) => setError(String(reason)));
            }}>Copy message</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>}
    </article>
  );
}
