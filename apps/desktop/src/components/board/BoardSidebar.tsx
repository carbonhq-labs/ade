import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AtSign, Hash, Inbox, Plus, UsersRound } from "lucide-react";

import { ArrowDownOutline18, ArrowUpOutline18, ClipboardCheckGlyph18, MsgWriting, Thread } from "@/components/icons/nucleo";
import { HeaderIconButton } from "@/components/layout/IssueTabs";
import ShortcutKeys from "@/components/ShortcutKeys";
import { Button } from "@/components/ui/button";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "@/components/ui/context-menu";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useHotkey } from "@/hooks/useHotkey";
import { useChord } from "@/hooks/useShortcuts";
import { changesChannelOrder, orderable, sendChannelMove, stepChannelMove, type ChannelMove } from "@/lib/board/channelOrder";
import type { BoardOverview } from "@/lib/board/types";
import type { Chord } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";
import "./board.css";
import { OPENS_TAB } from "@/lib/newTabIntent";
import { CHANNEL_ATTR, useChannelDrag } from "./useChannelDrag";

export const BOARD_VIEWS = ["inbox", "threads", "mentions", "tasks"] as const;
export type BoardViewName = typeof BOARD_VIEWS[number];
/// `thread` is the thread open beside the list, kept on the route so each
/// Atoms tab remembers its own and Back closes it.
export type BoardRoute = { kind: BoardViewName; thread?: string } | { kind: "channel"; path: string; thread?: string };

export const BOARD_LABELS = { inbox: "Inbox", threads: "Threads", mentions: "Mentions", tasks: "Tasks" } satisfies Record<BoardViewName, string>;

const ICONS = { inbox: Inbox, threads: Thread, mentions: AtSign, tasks: ClipboardCheckGlyph18 };

export function boardRouteKey(route: BoardRoute) {
  return route.kind === "channel" ? `board:channel:${route.path}` : `board:${route.kind}`;
}

export function BoardRouteIcon({ route, atom, className = "size-4 shrink-0" }: { route: BoardRoute; atom?: boolean; className?: string }) {
  const Icon = route.kind === "channel" ? atom ? MsgWriting : Hash : ICONS[route.kind];
  return <Icon className={className} aria-hidden />;
}

export function BoardSidebar({ overview, route, onOpen, onCreate, onMoveChannel, followedByAtoms = true }: {
  followedByAtoms?: boolean;
  overview?: BoardOverview;
  route?: BoardRoute;
  onOpen: (route: BoardRoute) => void;
  onCreate: () => void;
  /// Draws the move at once and rejects with the server's reason on a refusal.
  /// Absent, the Channels section does not reorder.
  onMoveChannel?: (move: ChannelMove) => Promise<BoardOverview | void>;
}) {
  const all = overview?.channels ?? NO_CHANNELS;
  const channels = all.filter(orderable);
  const list = useRef<HTMLDivElement>(null);
  // Why the open menu closed. A move puts focus on its row itself and a click
  // away goes where it was clicked; anything else (Escape) lands on the menu's
  // own row, since Radix would return it to whatever had focus before, which
  // need not be that row, and the keys then move the wrong channel.
  const closing = useRef<"moved" | "outside" | null>(null);
  const [said, setSaid] = useState("");
  const [error, setError] = useState("");
  // Cleared first, so the same sentence twice in a row is still read out.
  const announce = (text: string) => {
    setSaid("");
    requestAnimationFrame(() => setSaid(text));
  };
  const [landed, setLanded] = useState<string | null>(null);
  useEffect(() => {
    if (!landed) return;
    const timer = window.setTimeout(() => setLanded(null), 900);
    return () => window.clearTimeout(timer);
  }, [landed]);

  /// Every path — drag, menu, keys — ends here. `focus` puts focus back on the
  /// row, which the reorder can take it off of.
  const commit = async (move: ChannelMove, focus = false) => {
    if (!onMoveChannel || !changesChannelOrder(all, move)) return;
    setError("");
    const result = sendChannelMove(all, move, onMoveChannel);
    setLanded(move.path);
    if (focus) requestAnimationFrame(() => rowOf(list.current, move.path)?.focus());
    const { ok, message } = await result;
    if (ok) announce(message);
    else {
      setLanded(null);
      setError(message);
    }
  };
  const step = (path: string, delta: -1 | 1) => {
    const move = stepChannelMove(channels, path, delta);
    if (move) void commit(move, true);
  };

  // The keys act on the channel with focus, so they listen only while one has it.
  const [focused, setFocused] = useState<string | null>(null);
  const keys = !!onMoveChannel && !!focused;
  useHotkey("atom.moveUp", () => focused && step(focused, -1), { enabled: keys, page: true });
  useHotkey("atom.moveDown", () => focused && step(focused, 1), { enabled: keys, page: true });
  const keyshortcuts = [useChord("atom.moveUp"), useChord("atom.moveDown")]
    .filter((c): c is Chord => !!c).map(ariaChord).join(" ");

  const { drag, start } = useChannelDrag({ channels: all, list, onDrop: (move) => void commit(move) });
  const line = drag?.target?.line;

  return (
    <div className="board-sidebar">
      <section aria-label="Board">
        <h2 className="board-sidebar-heading">Board</h2>
        {BOARD_VIEWS.map((kind) => (
          <button type="button" {...OPENS_TAB} className="board-sidebar-row" key={kind} aria-current={route?.kind === kind ? "page" : undefined}
            onClick={() => onOpen({ kind })}>
            <BoardRouteIcon route={{ kind }} />
            <span className="truncate">{BOARD_LABELS[kind]}</span>
            <span className="board-sidebar-mark">{overview?.counts[kind] || undefined}</span>
          </button>
        ))}
      </section>
      <section aria-label="Channels">
        <div className="board-sidebar-heading">
          <h2>Channels</h2>
          <HeaderIconButton label="Create channel" size="icon-xs" disabled={overview?.state !== "on"} onClick={onCreate}>
            <Plus />
          </HeaderIconButton>
        </div>
        <div ref={list}
          onFocus={(e) => setFocused((e.target as HTMLElement).getAttribute(CHANNEL_ATTR))}
          onBlur={(e) => { if (!list.current?.contains(e.relatedTarget as Node)) setFocused(null); }}>
          {channels.map((channel) => {
            const row = (
              <button type="button" {...OPENS_TAB} key={channel.path} {...{ [CHANNEL_ATTR]: channel.path }}
                className={cn("board-sidebar-row", drag?.path === channel.path && "board-channel-dragging", landed === channel.path && "board-channel-landed")}
                aria-current={route?.kind === "channel" && route.path === channel.path ? "page" : undefined}
                aria-keyshortcuts={onMoveChannel && keyshortcuts || undefined}
                onPointerDown={onMoveChannel && ((e) => start(e, channel.path))}
                onClick={() => onOpen({ kind: "channel", path: channel.path })}>
                <BoardRouteIcon route={{ kind: "channel", path: channel.path }} />
                <span className="truncate">{channel.path}</span>
                <span className="board-sidebar-mark">
                  {channel.shared && <UsersRound className="size-3" aria-label="Shared channel" />}
                  {channel.unread > 0 && <span className="board-unread" aria-label={`${channel.unread} unread`} />}
                </span>
              </button>
            );
            if (!onMoveChannel) return row;
            const up = stepChannelMove(channels, channel.path, -1);
            const down = stepChannelMove(channels, channel.path, 1);
            return (
              <ContextMenu key={channel.path}>
                <ContextMenuTrigger asChild>{row}</ContextMenuTrigger>
                {/* After a move, focus is put back by `commit`: Radix's own return would race the reorder. */}
                <ContextMenuContent className="w-max min-w-48 whitespace-nowrap"
                  onInteractOutside={() => { closing.current ??= "outside"; }}
                  onCloseAutoFocus={(e) => {
                    const why = closing.current;
                    closing.current = null;
                    if (why === "outside") return;
                    e.preventDefault();
                    if (!why) rowOf(list.current, channel.path)?.focus();
                  }}>
                  <ContextMenuItem disabled={!up} onSelect={() => { if (up) { closing.current = "moved"; void commit(up, true); } }}>
                    <ArrowUpOutline18 />Move up<ShortcutKeys ids={["atom.moveUp"]} className="ml-auto pl-4" />
                  </ContextMenuItem>
                  <ContextMenuItem disabled={!down} onSelect={() => { if (down) { closing.current = "moved"; void commit(down, true); } }}>
                    <ArrowDownOutline18 />Move down<ShortcutKeys ids={["atom.moveDown"]} className="ml-auto pl-4" />
                  </ContextMenuItem>
                </ContextMenuContent>
              </ContextMenu>
            );
          })}
        </div>
        {overview?.state === "on" && !channels.length && <p className="px-2 pt-1.5 text-xs text-muted-foreground">Channels you make show here.</p>}
        {error && <p role="alert" className="px-2 pt-1.5 text-xs text-destructive">{error}</p>}
        <p className="sr-only" aria-live="polite" aria-atomic="true">{said}</p>
      </section>
      {drag && createPortal(<>
        {line && <div aria-hidden className="board-drop-line" style={{ left: line.x, top: line.y, width: line.width }} />}
        <div aria-hidden className="board-drag-ghost" style={{ transform: `translate(${drag.x + 12}px, ${drag.y + 10}px)` }}>
          <Hash className="size-3.5 shrink-0" />
          <span className="truncate">{drag.path}</span>
        </div>
      </>, document.body)}
      {followedByAtoms && <h2 className="board-sidebar-heading">Atoms</h2>}
    </div>
  );
}

const NO_CHANNELS: BoardOverview["channels"] = [];

function rowOf(list: HTMLElement | null, path: string): HTMLElement | null {
  return [...list?.querySelectorAll<HTMLElement>(`[${CHANNEL_ATTR}]`) ?? []].find((el) => el.getAttribute(CHANNEL_ATTR) === path) ?? null;
}

/// A chord as `aria-keyshortcuts` spells it, so a screen reader names the keys
/// on the row itself.
function ariaChord(chord: Chord): string {
  const key = chord.key.length === 1 ? chord.key.toUpperCase() : chord.key;
  return [chord.meta && "Meta", chord.alt && "Alt", chord.shift && "Shift", key].filter(Boolean).join("+");
}

export function CreateBoardChannelDialog({ onClose, onCreate }: { onClose: () => void; onCreate: (path: string) => Promise<void> }) {
  const [path, setPath] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New channel</DialogTitle>
          <DialogDescription>Only you can read the channel until you share it.</DialogDescription>
        </DialogHeader>
        <form className="grid gap-3" onSubmit={async (event) => {
          event.preventDefault();
          if (!path.trim() || busy) return;
          setError("");
          setBusy(true);
          try { await onCreate(path.trim()); } catch (reason) { setError(String(reason)); } finally { setBusy(false); }
        }}>
          <Input autoFocus required aria-label="Channel name" placeholder="project/releases" value={path}
            disabled={busy} onChange={(event) => setPath(event.currentTarget.value)} />
          {error && <p role="alert" className="text-ui text-destructive">{error}</p>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={busy || !path.trim()}>{busy ? "Creating…" : "Create channel"}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
