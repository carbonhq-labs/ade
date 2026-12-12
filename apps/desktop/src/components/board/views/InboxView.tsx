import { useId, useMemo, useState, type ReactNode } from "react";
import { Hash, Inbox, Shapes, Tag, UserRound } from "lucide-react";
import { ChevronDownOutline12 } from "@/components/icons/nucleo";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { BoardAuthor, BoardChannel, BoardInboxRow } from "@/lib/board/types";
import { BoardListRow, BoardViewEmpty, BoardViewSearch, type AtomLooks, type BoardIcon } from "./BoardViewParts";

type Filter = "channel" | "author" | "kind" | "label";
type Filters = Record<Filter, string>;

const emptyFilters: Filters = { channel: "", author: "", kind: "", label: "" };
const filterControls = [
  { key: "channel", label: "Channel", all: "All channels", Icon: Hash },
  { key: "author", label: "Author", all: "All authors", Icon: UserRound },
  { key: "kind", label: "Kind", all: "All kinds", Icon: Shapes },
  { key: "label", label: "Labels", all: "All labels", Icon: Tag },
] satisfies { key: Filter; label: string; all: string; Icon: BoardIcon }[];

function authorKey(author: BoardAuthor) {
  return `${author.kind}:${author.id}`;
}

function labelKey(key: string, value: string) {
  return JSON.stringify([key, value]);
}

function filterOptions(rows: readonly BoardInboxRow[], channels: readonly BoardChannel[]) {
  const options = {
    channel: new Map(channels.map(({ path }) => [path, path])),
    author: new Map<string, string>(),
    kind: new Map([["post", "Post"], ["task", "Task"]]),
    label: new Map<string, string>(),
  };
  for (const { root } of rows) {
    options.channel.set(root.channel, root.channel);
    options.author.set(authorKey(root.author), root.author.name);
    if (root.labels.kind) options.kind.set(`label:${root.labels.kind}`, root.labels.kind);
    for (const [key, value] of Object.entries(root.labels)) {
      options.label.set(labelKey(key, value), `${key}=${value}`);
    }
  }
  return options;
}

function matches({ root, latest }: BoardInboxRow, filters: Filters, query: string) {
  if (filters.channel && root.channel !== filters.channel) return false;
  if (filters.author && authorKey(root.author) !== filters.author) return false;
  if (filters.kind && filters.kind !== (root.task ? "task" : "post") && filters.kind !== `label:${root.labels.kind}`) return false;
  const labels = Object.entries(root.labels);
  if (filters.label && !labels.some(([key, value]) => labelKey(key, value) === filters.label)) return false;
  if (!query) return true;
  return [root.text, root.task?.title, root.channel, root.author.name, root.author.handle,
    latest?.text, latest?.author.name, ...labels.map(([key, value]) => `${key}=${value}`)]
    .some((value) => value?.toLocaleLowerCase().includes(query));
}

function InboxGroup({ label, count, children }: { label: string; count?: number; children: ReactNode }) {
  const [expanded, setExpanded] = useState(true);
  const id = useId();
  return (
    <section>
      <h2>
        <button type="button" className="board-inbox-group" aria-expanded={expanded} aria-controls={id} onClick={() => setExpanded(!expanded)}>
          <ChevronDownOutline12 aria-hidden="true" className="size-2.5 shrink-0 text-muted-foreground" />
          {label}
          {count !== undefined && <span className="font-normal text-muted-foreground">{count}</span>}
        </button>
      </h2>
      <ul className="board-view-list" id={id} hidden={!expanded}>{children}</ul>
    </section>
  );
}

type InboxViewProps = {
  rows: readonly BoardInboxRow[];
  channels?: readonly BoardChannel[];
  atomLooks?: AtomLooks;
  unreadCount?: number;
  selectedThreadId?: string;
  onOpenThread: (id: string) => void;
  pagination?: { loading: boolean; error?: string; onLoad: () => void };
};

const noChannels: readonly BoardChannel[] = [];

/// The Inbox lets the reader triage across channels without losing the open thread.
export function InboxView({
  rows, channels = noChannels, atomLooks, unreadCount, selectedThreadId, onOpenThread, pagination,
}: InboxViewProps) {
  const [filters, setFilters] = useState(emptyFilters);
  const [query, setQuery] = useState("");
  const heading = useId();
  const options = useMemo(() => filterOptions(rows, channels), [rows, channels]);
  const channelsByPath = useMemo(() => new Map(channels.map(channel => [channel.path, channel])), [channels]);
  const term = query.trim().toLocaleLowerCase();
  const filtering = Boolean(term || Object.values(filters).some(Boolean));
  const unread: BoardInboxRow[] = [];
  const earlier: BoardInboxRow[] = [];
  for (const row of rows) {
    if (matches(row, filters, term)) (row.root.unread ? unread : earlier).push(row);
  }
  const count = unreadCount ?? rows.reduce((total, { root }) => total + Number(root.unread), 0);
  function showRow({ root, latest }: BoardInboxRow) {
    return (
      <BoardListRow
        key={root.id}
        post={root}
        activityAt={latest?.createdAt ?? root.lastReplyAt ?? root.createdAt}
        channel={channelsByPath.get(root.channel)}
        atomLooks={atomLooks}
        selected={root.id === selectedThreadId}
        onOpen={() => onOpenThread(root.id)}
      />
    );
  }

  return (
    <section className="board-view board-inbox" aria-labelledby={heading}>
      <div className="board-view-heading board-inbox-heading">
        <h1 id={heading}>Inbox</h1>
        {count > 0 && <span className="board-view-count" aria-label={`${count} unread`}>{count}</span>}
        <div className="board-inbox-filters" role="group" aria-label="Inbox filters">
          {filterControls.map(({ key, label, all, Icon }) => {
            const value = filters[key];
            const selected = options[key].get(value);
            return (
              <DropdownMenu key={key}>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="board-inbox-filter"
                    data-filtered={Boolean(value)}
                    aria-label={selected ? `${label}: ${selected}` : label}
                    title={selected}
                  >
                    <Icon aria-hidden="true" className="size-3.5" />
                    <span className="truncate">{selected ?? label}</span>
                    <ChevronDownOutline12 aria-hidden="true" className="size-2.5" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="min-w-40 w-max max-w-64">
                  <DropdownMenuRadioGroup value={value} onValueChange={(next) => setFilters(previous => ({ ...previous, [key]: next }))}>
                    <DropdownMenuRadioItem value="">{all}</DropdownMenuRadioItem>
                    {[...options[key]].sort((a, b) => a[1].localeCompare(b[1])).map(([id, name]) => (
                      <DropdownMenuRadioItem key={id} value={id} textValue={name}>
                        <span className="truncate" title={name}>{name}</span>
                      </DropdownMenuRadioItem>
                    ))}
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            );
          })}
        </div>
      </div>
      <BoardViewSearch value={query} onChange={setQuery} label="Search messages" showShortcut />
      <div className="board-view-scroll">
        {unread.length > 0 && <InboxGroup label="Unread" count={unread.length}>{unread.map(showRow)}</InboxGroup>}
        {earlier.length > 0 && <InboxGroup label="Earlier">{earlier.map(showRow)}</InboxGroup>}
        {!unread.length && !earlier.length && (
          <BoardViewEmpty
            Icon={Inbox}
            title={filtering ? "No matching messages" : "Nothing here yet"}
            action={filtering && (
              <Button type="button" size="sm" variant="outline" onClick={() => { setFilters(emptyFilters); setQuery(""); }}>
                Clear filters
              </Button>
            )}
          >
            {filtering ? "Try another search or filter." : "Posts from your channels will appear here."}
          </BoardViewEmpty>
        )}
        {pagination && (
          <div className="flex flex-col items-center gap-2 py-3">
            {pagination.error && <p role="alert" className="text-xs text-destructive">{pagination.error}</p>}
            <Button type="button" size="sm" variant="outline" disabled={pagination.loading} onClick={pagination.onLoad}>
              {pagination.loading ? "Loading…" : pagination.error ? "Retry loading more" : "Load more"}
            </Button>
          </div>
        )}
      </div>
    </section>
  );
}
