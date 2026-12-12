import { useId, useRef, useState, type ReactNode } from "react";
import { CheckCheck, Undo2 } from "lucide-react";
import { MagnifierOutline18 } from "@/components/icons/nucleo/MagnifierOutline18";
import { Thread } from "@/components/icons/nucleo/Thread";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { BoardChannel, BoardPost, BoardThreadCard } from "@/lib/board/types";
import type { BoardMention } from "../BoardComposer";
import { BoardPostRow, type BoardLink } from "../BoardPostRow";
import { ThreadSettleButton } from "../BoardThreadPane";
import { BoardViewChannelIcon, BoardViewEmpty, BoardViewSearch, type AtomLooks } from "./BoardViewParts";
import { OPENS_TAB } from "@/lib/newTabIntent";

const names = new Intl.ListFormat(undefined, { type: "conjunction" });

type Reply = { id: string; text: string; alsoPost: boolean; attachments?: string[] };
type ReplyComposer = {
  root: BoardPost;
  onSend: (text: string, alsoPost: boolean, attachments?: string[]) => Promise<void>;
};

type ThreadsViewProps = {
  cards?: readonly BoardThreadCard[];
  settled: boolean;
  onToggleSettled: () => void;
  status?: ReactNode;
  channels?: readonly BoardChannel[];
  atomLooks?: AtomLooks;
  getMentions?: (channel: string) => readonly BoardMention[];
  onOpenThread: (id: string) => void;
  onReply: (reply: Reply) => Promise<void>;
  onOpenLink?: (link: BoardLink) => void;
  renderReplyComposer: (props: ReplyComposer) => ReactNode;
};

function ThreadPreview({ card: { root, latest, hidden }, channel, atomLooks, getMentions, onOpenThread, onReply, onOpenLink, renderReplyComposer }: {
  card: BoardThreadCard;
  channel?: BoardChannel;
} & Pick<ThreadsViewProps, "atomLooks" | "getMentions" | "onOpenThread" | "onReply" | "onOpenLink" | "renderReplyComposer">) {
  const [settleError, setSettleError] = useState<string | null>(null);
  const newest = latest.reduce<BoardPost | undefined>((mostRecent, post) => (
    !mostRecent || Date.parse(post.createdAt) >= Date.parse(mostRecent.createdAt) ? post : mostRecent
  ), undefined);
  const hiddenCount = hidden + latest.length - Number(!!newest);
  const peopleById = new Map(
    [root.author, ...root.replyAuthors, ...latest.map(post => post.author)]
      .map(author => [`${author.kind}:${author.id}`, author.name]),
  );
  const people = names.format([...peopleById.values()]);
  const mentions = getMentions?.(root.channel);

  return (
    <article className="board-thread-card">
      <header className="board-thread-card-heading">
        <h2 className="min-w-0">
          <button type="button" {...OPENS_TAB} className="board-thread-channel" onClick={() => onOpenThread(root.id)}>
            <BoardViewChannelIcon path={root.channel} channel={channel} atomLooks={atomLooks} size={14} />
            <span className="truncate" title={root.channel}>{root.channel}</span>
          </button>
        </h2>
        <span className="truncate text-xs text-muted-foreground" title={people}>· {people}</span>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {latest.some(post => post.unread) && <span className="board-thread-new board-view-positive">
            <span className="board-view-dot" data-unread="true" aria-hidden="true" />New reply
          </span>}
          <ThreadSettleButton root={root} onError={setSettleError} />
        </div>
      </header>
      <BoardPostRow post={root} mentions={mentions} onLink={onOpenLink} />
      {hiddenCount > 0 && (
        <button type="button" {...OPENS_TAB} className="board-thread-more" onClick={() => onOpenThread(root.id)}>
          {hiddenCount} more {hiddenCount === 1 ? "reply" : "replies"}
        </button>
      )}
      {newest && <BoardPostRow post={newest} mentions={mentions} onLink={onOpenLink} />}
      {settleError && <p role="alert" className="text-sm text-destructive">{settleError}</p>}
      {!root.settled && root.labels["carbon.ask"] !== "secret" &&
        renderReplyComposer({ root, onSend: (text, alsoPost, attachments) => onReply({ id: root.id, text, alsoPost, attachments }) })}
    </article>
  );
}

/// Each card keeps its inline reply attached to the thread root it previews.
export function ThreadsView({
  cards, settled, onToggleSettled, status, channels, atomLooks, getMentions, onOpenThread, onReply, onOpenLink, renderReplyComposer,
}: ThreadsViewProps) {
  const heading = useId();
  const searchButton = useRef<HTMLButtonElement>(null);
  const [query, setQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const term = query.trim().toLocaleLowerCase();
  const shown = term ? cards?.filter(({ root, latest }) => (
    [root.channel, ...[root, ...latest].flatMap(post => [post.text, post.author.name])]
      .some(value => value.toLocaleLowerCase().includes(term))
  )) : cards;

  function toggleSearch() {
    if (searchOpen) setQuery("");
    setSearchOpen(!searchOpen);
  }

  return (
    <section className="board-view" aria-labelledby={heading}>
      <div className="board-view-heading board-threads-heading">
        <Thread aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        <h1 id={heading}>{settled ? "Settled threads" : "Threads"}</h1>
        {!settled && <p className="truncate text-xs text-muted-foreground">Threads you started, replied to or were mentioned in</p>}
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              ref={searchButton}
              type="button"
              size="icon-sm"
              variant="ghost"
              aria-label="Search threads"
              aria-expanded={searchOpen}
              className="ml-auto text-muted-foreground"
              onClick={toggleSearch}
            >
              <MagnifierOutline18 aria-hidden="true" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Search threads</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button type="button" size="icon-sm" variant="ghost" className="shrink-0 text-muted-foreground"
              aria-label={settled ? "Show active threads" : "Show settled threads"} onClick={onToggleSettled}>
              {settled ? <Undo2 aria-hidden="true" /> : <CheckCheck aria-hidden="true" />}
            </Button>
          </TooltipTrigger>
          <TooltipContent>{settled ? "Show active threads" : "Show settled threads"}</TooltipContent>
        </Tooltip>
      </div>
      {searchOpen && (
        <div className="mx-4">
          <BoardViewSearch value={query} onChange={setQuery} label="Search threads" autoFocus onEscape={() => {
            setSearchOpen(false);
            searchButton.current?.focus();
          }} />
        </div>
      )}
      <div className="board-view-scroll">
        {status}
        {shown && (shown.length ? (
          <div className="board-threads-cards">
            {shown.map(card => (
              <ThreadPreview
                key={card.root.id}
                card={card}
                channel={channels?.find(channel => channel.path === card.root.channel)}
                atomLooks={atomLooks}
                getMentions={getMentions}
                onOpenThread={onOpenThread}
                onReply={onReply}
                onOpenLink={onOpenLink}
                renderReplyComposer={renderReplyComposer}
              />
            ))}
          </div>
        ) : (
          <BoardViewEmpty
            Icon={Thread}
            title={term ? "No matching threads" : settled ? "No settled threads" : "No threads yet"}
            action={term && <Button type="button" size="sm" variant="outline" onClick={() => setQuery("")}>Clear search</Button>}
          >
            {term ? "Try another search." : settled ? "Threads you settle will appear here." : "Threads you start, reply to, or get mentioned in will appear here."}
          </BoardViewEmpty>
        ))}
      </div>
    </section>
  );
}
