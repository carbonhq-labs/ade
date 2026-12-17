import { useWorkspacePreview } from "@/components/WorkspacePreview";
import { cloudDialog, useCloudAccount } from "@/lib/workspaceCloud";
import { FILE_MANAGER } from "@/lib/platform";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type Ref } from "react";
import { createPortal } from "react-dom";
import { Cloud, FolderOpen, Plus, Search, Star, X } from "lucide-react";

import { HeaderIconButton } from "@/components/layout/IssueTabs";
import "./atoms-workspace.css";
import { SidebarFrame, SlidingSidebar } from "@/components/layout/AppShell";
import { useSidebarResize } from "@/components/ResizeHandle";
import { AGENT_NAMES } from "@/components/settings/agentConfig";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import type { AgentEvent, Harness, SessionStatus } from "@/types/events";
import { AtomConversation } from "@/components/atoms/AtomConversation";
import { stripTasks } from "@/lib/atomAsks";
import type { MessageReaction } from "@/lib/messageReactions";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "@/components/ui/context-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ArrowDownOutline18, ArrowUpOutline18, StarGlyph18, StarOutline18 } from "@/components/icons/nucleo";
import ShortcutKeys from "@/components/ShortcutKeys";
import { useHotkey } from "@/hooks/useHotkey";
import { useChord } from "@/hooks/useShortcuts";
import type { Chord } from "@/lib/shortcuts";
import { changesOrder, favoriteMove, FAVORITES_FULL, favoritesFull, fullRefusal, sendMove, stepMove, type AtomMove } from "./atomOrder";
import { useAtomDrag, ZONE_ATTR } from "./useAtomDrag";
import AtomAvatar from "./AtomAvatar";
import NewAtomDialog from "./NewAtomDialog";
import { atomPresence, atomPreview, type Atom, type AtomInventory, type AtomPresence, type AtomTask } from "./types";
import { useSessionDerived } from "@/lib/sessionStore";
import { OPENS_TAB } from "@/lib/newTabIntent";
import { load as loadOpenApps } from "@/lib/openWith";
import { invoke, LOCAL } from "@/lib/transport";

export type AtomsPageProps = {
  sidebarCollapsed: boolean;
  boardSections?: ReactNode;
  boardCurrentAtomId?: string;
  detailsOpen: boolean;
  onToggleDetails: () => void;
  /// Moves an Atom within or between the favorites grid and the list,
  /// drawing it at once; rejects with the server's reason when refused.
  onMoveAtom: (move: AtomMove) => Promise<void>;
  inventory: AtomInventory | null;
  error: string;
  act: <T>(command: string, args: Record<string, unknown>) => Promise<T>;
  /// The agent a new task would start on, offered first for a new Atom.
  harness: Harness;
  agents: Harness[];
  /// The Atom whose chat is shown; null while a task tab is lit.
  selectedId: string | null;
  onSelect: (id: string) => void;
  tasks: (atom: Atom) => AtomTask[];
  preview?: (sessionId: string) => string | undefined;
  status: (sessionId: string) => SessionStatus;
  thinking: (sessionId: string) => boolean;
  asking: ReadonlySet<string>;
  /// Tasks still waiting on something the chat draws no card for (`uncoveredAsks`).
  uncovered?: ReadonlySet<string>;
  chat: (atom: Atom) => ReactNode;
  composer: (atom: Atom) => ReactNode;
  /// The session's floating card, holding the composer while a New tab, a
  /// Page or an expanded tool fills the view.
  floating?: (atom: Atom) => ReactNode;
  onOpenSession: (id: string) => void;
};

/// Whether an Atom wants the reader: a card of its own or of a session it
/// started, or a reply nobody has read yet.
export function atomNeedsYou(atom: Atom, tasks: AtomTask[], status: SessionStatus, asking: ReadonlySet<string>) {
  return asking.has(atom.sessionId) || status === "completed" || tasks.some((t) => t.waiting);
}

/// Each Atom with what the list and the chat header draw for it.
function rosterOf(props: AtomsPageProps) {
  return (props.inventory?.atoms ?? []).map((atom) => {
    const tasks = props.tasks(atom);
    const status = props.status(atom.sessionId);
    return {
      atom, tasks,
      presence: atomPresence(status, props.thinking(atom.sessionId), props.asking.has(atom.sessionId), tasks),
    };
  });
}

/// The Atoms page: the list, the selected Atom's chat, and its panel. A task
/// tab hides the page and shows the task in the session column, with the list
/// (`AtomList`) as that column's sidebar.
export default function AtomsPage({ active = true, fullView = false, mainHost, boardBody, boardActive = false, ...props }: AtomsPageProps & {
  /// A task tab has its own docked list while this one is hidden.
  active?: boolean;
  fullView?: boolean;
  mainHost?: Ref<HTMLDivElement>;
  boardBody?: ReactNode;
  boardActive?: boolean;
}) {
  const workspace = useWorkspacePreview();
  const preview = workspace && (workspace.demo || boardActive);
  const { inventory, error, selectedId } = props;
  const selected = rosterOf(props).find((row) => row.atom.id === selectedId);
  const [creating, setCreating] = useState(false);
  return (
    <main aria-label={preview ? "Board" : "Atoms"} className="flex min-w-0 flex-1">
      <SlidingSidebar open={!props.sidebarCollapsed} ready>
        <SidebarFrame>
          {preview ? <BoardList>{props.boardSections}</BoardList> :
            <AtomList {...props} currentId={props.boardCurrentAtomId ?? selectedId} active={active} />}
        </SidebarFrame>
      </SlidingSidebar>
      <div className="content-backdrop relative flex min-w-0 flex-1 flex-col">
        <div ref={mainHost} className={cn("flex min-h-0 min-w-0 flex-col overflow-hidden", fullView && "flex-1")} />
        {boardBody}
        {selected ? (
          <AtomView key={selected.atom.id} {...props} atom={selected.atom} childTasks={selected.tasks} presence={selected.presence}
            visible={!fullView && !boardActive && !boardBody} suspended={boardActive || !!boardBody} />
        ) : !boardActive && !boardBody && (error && !inventory ? (
          <p role="alert" className="m-auto max-w-sm text-center text-ui text-destructive">{error}</p>
        ) : inventory && !inventory.atoms.length ? (
          <div className="m-auto flex max-w-sm flex-col items-center gap-3 text-center">
            <p className="text-ui text-muted-foreground">
              Atoms are always-on assistants. They answer questions, run work in your projects, and keep watch on it.
            </p>
            <Button size="sm" onClick={() => setCreating(true)}><Plus />New Atom</Button>
          </div>
        ) : null)}
      </div>
      {creating && (
        <NewAtomDialog
          {...props}
          onClose={() => setCreating(false)}
          onCreated={(id) => {
            setCreating(false);
            props.onSelect(id);
          }}
        />
      )}
    </main>
  );
}

function BoardList({ children }: { children: ReactNode }) {
  const { style, handle } = useSidebarResize({ reserveChatSpace: true });
  return <nav aria-label="Board" className="relative flex shrink-0 flex-col" style={style}>
    <div className="min-h-0 overflow-y-auto px-2">{children}</div>
    {handle}
  </nav>;
}

/// The Atoms list with its search and New Atom. On the page's own sidebar for
/// an Atom's chat, and on the session column's for a task tab, so switching
/// between the two never moves the list.
export function AtomList({ active = true, ...props }: AtomsPageProps & {
  /// The Atom lit in the list: the one whose chat is shown, or the one that
  /// started the task on screen.
  currentId: string | null;
  active?: boolean;
}) {
  const { inventory, error, onSelect, currentId, onMoveAtom } = props;
  const sharedFolder = inventory?.sharedFolder;
  const { style, handle } = useSidebarResize({ reserveChatSpace: active && !props.sidebarCollapsed });
  const roster = rosterOf(props);
  const [creating, setCreating] = useState(false);
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState("");
  const [folderError, setFolderError] = useState("");
  const openSharedFolder = async (path: string) => {
    setFolderError("");
    try {
      const finder = (await loadOpenApps()).find(app => app.kind === "files");
      if (!finder) throw new Error(`${FILE_MANAGER} is unavailable.`);
      await invoke("open_in_app", { appPath: finder.path, path }, LOCAL);
    } catch (error) {
      setFolderError(`Could not open the shared folder. ${String(error)}`);
    }
  };
  const searchButton = useRef<HTMLButtonElement>(null);
  const nav = useRef<HTMLElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const filter = query.trim().toLocaleLowerCase();
  const { w } = useCloudAccount();
  const cloudAtoms = w?.machines.filter(m => m.kind === "atom" && m.name.toLocaleLowerCase().includes(filter)) ?? [];
  const matches = roster.filter(({ atom }) => (atom.name + " " + atom.role).toLocaleLowerCase().includes(filter));
  const closeSearch = () => {
    setSearching(false);
    setQuery("");
    requestAnimationFrame(() => searchButton.current?.focus());
  };

  const atoms = inventory?.atoms ?? NO_ATOMS;
  const shown = matches.map(({ atom }) => atom);
  const full = favoritesFull(atoms);
  const [said, setSaid] = useState("");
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
  const refuse = (atom: Atom) => announce(fullRefusal(atom.name));

  /// Every path — drag, menu, keys — ends here. `focus` follows the Atom to
  /// its new place, since crossing between the grid and the list remounts it.
  const commit = async (move: AtomMove, focus = false) => {
    const result = sendMove(atoms, move, onMoveAtom);
    if (changesOrder(atoms, move)) {
      setLanded(move.id);
      if (focus) requestAnimationFrame(() => nav.current?.querySelector<HTMLElement>(`[data-atom-id="${move.id}"]`)?.focus());
    }
    announce((await result).message);
  };
  const step = (id: string, delta: -1 | 1) => {
    const move = stepMove(shown, id, delta);
    if (move) void commit(move, true);
  };
  const toggleFavorite = (atom: Atom) => {
    if (!atom.favorite && full) return refuse(atom);
    void commit(favoriteMove(atoms, atom.id, !atom.favorite), true);
  };

  // The keys act on the Atom with focus, so they listen only while one has it.
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const focused = focusedId ? atoms.find((a) => a.id === focusedId) : undefined;
  useHotkey("atom.moveUp", () => focused && step(focused.id, -1), { enabled: !!focused, page: true });
  useHotkey("atom.moveDown", () => focused && step(focused.id, 1), { enabled: !!focused, page: true });
  useHotkey("atom.favorite", () => focused && toggleFavorite(focused), { enabled: !!focused, page: true });
  const keyshortcuts = [useChord("atom.moveUp"), useChord("atom.moveDown"), useChord("atom.favorite")]
    .filter((c): c is Chord => !!c).map(ariaChord).join(" ");

  const { drag, start } = useAtomDrag({ atoms, root: nav, scroller, onDrop: (move) => void commit(move), onRefused: refuse });

  function entry({ atom: item, presence }: typeof roster[number], pinned: boolean) {
    const up = stepMove(shown, item.id, -1);
    const down = stepMove(shown, item.id, 1);
    return (
      <li key={item.id} className={cn("group/atom relative min-w-0", drag?.atom.id === item.id && "atom-dragging", landed === item.id && "atom-landed")}>
        <ContextMenu>
          <ContextMenuTrigger asChild>
            <button type="button" {...OPENS_TAB} data-atom-id={item.id} className={pinned ? "atom-tile" : "atom-list-row"}
              aria-current={item.id === currentId ? "page" : undefined} aria-keyshortcuts={keyshortcuts || undefined}
              onPointerDown={(e) => start(e, item)} onClick={() => onSelect(item.id)}>
              <span className="relative flex shrink-0">
                <AtomAvatar look={item.look} size={pinned ? 54 : 36} presence={presence} />
              </span>
              <span className="min-w-0">
                <span className="block truncate">{item.name}</span>
                {!pinned && <span className="block truncate text-xs text-muted-foreground"><AtomPreview sessionId={item.sessionId} preview={props.preview} fallback={item.role || AGENT_NAMES[item.harness]} /></span>}
              </span>
            </button>
          </ContextMenuTrigger>
          {/* Focus is put back by `commit`, on the Atom's new place; Radix's own
              return would aim at the button a cross-side move unmounted. */}
          <ContextMenuContent className="w-max min-w-56 whitespace-nowrap" onCloseAutoFocus={(e) => e.preventDefault()}>
            <ContextMenuItem disabled={!up} onSelect={() => up && void commit(up, true)}>
              <ArrowUpOutline18 />Move up<ShortcutKeys ids={["atom.moveUp"]} className="ml-auto pl-4" />
            </ContextMenuItem>
            <ContextMenuItem disabled={!down} onSelect={() => down && void commit(down, true)}>
              <ArrowDownOutline18 />Move down<ShortcutKeys ids={["atom.moveDown"]} className="ml-auto pl-4" />
            </ContextMenuItem>
            <div role="separator" className="-mx-1 my-1 h-px bg-border" />
            {item.favorite ? (
              <ContextMenuItem onSelect={() => toggleFavorite(item)}>
                <StarOutline18 />Remove from favorites<ShortcutKeys ids={["atom.favorite"]} className="ml-auto pl-4" />
              </ContextMenuItem>
            ) : (
              <ContextMenuItem disabled={full} onSelect={() => toggleFavorite(item)} className={cn(full && "flex-wrap")}>
                <StarGlyph18 />Add to favorites<ShortcutKeys ids={["atom.favorite"]} className="ml-auto pl-4" />
                {full && <span className="basis-full pl-5 text-xs">{FAVORITES_FULL}</span>}
              </ContextMenuItem>
            )}
          </ContextMenuContent>
        </ContextMenu>
        {!pinned && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="ghost" size="icon-xs" type="button" aria-label={`Add ${item.name} to favorites`} aria-disabled={full || undefined}
                className="absolute right-1 top-1/2 -translate-y-1/2 bg-background text-muted-foreground transition-none active:not-aria-[haspopup]:-translate-y-1/2 opacity-0 group-hover/atom:opacity-100 focus-visible:opacity-100 aria-disabled:text-muted-foreground/50"
                onClick={() => toggleFavorite(item)}><Star /></Button>
            </TooltipTrigger>
            <TooltipContent side="right">{full ? FAVORITES_FULL : <>Add to favorites<ShortcutKeys ids={["atom.favorite"]} /></>}</TooltipContent>
          </Tooltip>
        )}
      </li>
    );
  }
  const pinned = matches.filter(({ atom }) => atom.favorite);
  const others = matches.filter(({ atom }) => !atom.favorite);
  // While an Atom is carried, the side it could move to shows even when empty,
  // as a place to drop it.
  const target = drag?.target;
  const zone = (favorite: boolean) => ({
    [ZONE_ATTR]: favorite ? "favorites" : "list",
    "data-over": target && target.move.favorite === favorite ? "" : undefined,
  });
  return (
    <nav ref={nav} aria-label="Atoms list" style={style} className="relative flex min-w-0 shrink-0 flex-col"
      onFocus={(e) => setFocusedId((e.target as HTMLElement).dataset.atomId ?? null)}
      onBlur={(e) => { if (!nav.current?.contains(e.relatedTarget as Node)) setFocusedId(null); }}>
      <div className="flex h-12 shrink-0 items-center gap-1 px-3">
        {searching ? <>
          <Input autoFocus aria-label="Search Atoms" placeholder="Search Atoms" value={query}
            onChange={event => setQuery(event.target.value)} onKeyDown={event => { if (event.key === "Escape") closeSearch(); }}
            className="h-7 min-w-0 flex-1" />
          <HeaderIconButton label="Close search" onClick={closeSearch}><X /></HeaderIconButton>
        </> : <>
          <h1 className="mr-auto text-sm font-medium">Atoms</h1>
          {sharedFolder && <HeaderIconButton label="Open shared folder" onClick={() => void openSharedFolder(sharedFolder)}><FolderOpen /></HeaderIconButton>}
          <Button ref={searchButton} variant="ghost" size="icon-sm" aria-label="Search Atoms" onClick={() => setSearching(true)}><Search /></Button>
          <HeaderIconButton label="New Atom" onClick={() => setCreating(true)}><Plus /></HeaderIconButton>
        </>}
      </div>
      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {folderError && <p role="alert" className="px-2 py-2 text-ui text-destructive">{folderError}</p>}
        {props.boardSections}
        {w?.plan && cloudAtoms.length > 0 && <section className="mb-3 grid gap-0.5">
          <h2 className="truncate px-2 py-1 text-xs font-medium text-muted-foreground">{w.name}</h2>
          {cloudAtoms.map(atom => <Button key={atom.id} variant="ghost" size="sm"
            className="min-w-0 justify-start rounded-full transition-colors active:translate-none!"
            onClick={() => cloudDialog.emit({ machine: atom.id })}>
            <Cloud /><span className="min-w-0 truncate">{atom.name}</span>
            <span className="ml-auto text-xs font-normal text-muted-foreground">{atom.state}</span>
          </Button>)}
        </section>}
        {(pinned.length > 0 || (drag && !drag.atom.favorite)) && (
          <ul aria-label="Favorite Atoms" className={cn("atom-favorites", !pinned.length && "atom-zone-empty")} {...zone(true)}>
            {pinned.map(row => entry(row, true))}
            {!pinned.length && <li className="atom-zone-hint">Drop here to add to favorites</li>}
            {target?.refused && <li aria-hidden className="atom-zone-refusal"><span>{FAVORITES_FULL}</span></li>}
          </ul>
        )}
        {(others.length > 0 || drag?.atom.favorite) && (
          <ul aria-label="Other Atoms" className={cn("atom-list grid gap-0.5", !others.length && "atom-zone-empty")} {...zone(false)}>
            {others.map(row => entry(row, false))}
            {!others.length && <li className="atom-zone-hint">Drop here to remove from favorites</li>}
          </ul>
        )}
        {filter && !matches.length && !cloudAtoms.length && <p role="status" className="px-2 py-2 text-ui text-muted-foreground">No matching Atoms</p>}
        {!inventory && !error && <p className="px-2 py-2 text-ui text-muted-foreground">Loading…</p>}
      </div>
      <p className="sr-only" aria-live="polite" aria-atomic="true">{said}</p>
      {drag && createPortal(<>
        {target?.line && <div aria-hidden className="atom-drop-line" style={{ left: target.line.x, top: target.line.y, width: target.line.width, height: target.line.height }} />}
        <div aria-hidden className="atom-drag-ghost" data-refused={target?.refused ? "" : undefined}
          style={{ transform: `translate(${drag.x + 12}px, ${drag.y + 10}px)` }}>
          <AtomAvatar look={drag.atom.look} size={20} presence="idle" />
          <span className="min-w-0">
            <span className="block truncate">{drag.atom.name}</span>
            {target?.refused && <span className="block text-xs text-destructive">{FAVORITES_FULL}</span>}
          </span>
        </div>
      </>, document.body)}
      {handle}
      {creating && (
        <NewAtomDialog
          {...props}
          onClose={() => setCreating(false)}
          onCreated={(id) => {
            setCreating(false);
            onSelect(id);
          }}
        />
      )}
    </nav>
  );
}

const NO_ATOMS: Atom[] = [];

/// A chord as `aria-keyshortcuts` spells it, so a screen reader names the keys
/// on the Atom itself.
function ariaChord(chord: Chord): string {
  const key = chord.key.length === 1 ? chord.key.toUpperCase() : chord.key;
  return [chord.meta && "Meta", chord.alt && "Alt", chord.shift && "Shift", key].filter(Boolean).join("+");
}

/// Gives a cut-off label its full text on hover, and a label that fits none,
/// so a title already shown whole grows no tooltip. Read at hover time, since
/// whether it fits moves with the window.
function titleIfTruncated(event: React.PointerEvent<HTMLElement>) {
  const el = event.currentTarget;
  if (el.scrollWidth > el.clientWidth) el.title = el.textContent ?? "";
  else el.removeAttribute("title");
}

function AtomView({ atom, act, childTasks: tasks, presence, visible, suspended, ...props }: AtomsPageProps & {
  atom: Atom; childTasks: AtomTask[]; presence: AtomPresence; visible: boolean; suspended: boolean;
}) {
  const editor = useRef<HTMLDivElement>(null);
  const { id, sessionId, look, reactions } = atom;
  const react = useCallback((messageId: string, emoji: MessageReaction, on: boolean) =>
    act<void>("atom_react", { id, sessionId, messageId, emoji, on }), [act, id, sessionId]);
  const conversation = useMemo(() => ({ editor, sessionId, look, presence, reactions, react }), [sessionId, look, presence, reactions, react]);
  // A task whose every wait is a card in the chat needs no row here. One still
  // waiting on something else — a secret request, or a card in a session the
  // task started, which stays with the task — keeps its row beside its card.
  const waiting = stripTasks(tasks, props.uncovered);
  return (
    <AtomConversation value={conversation}>
      <section aria-label={atom.name} className={cn("atom-conversation min-h-0 min-w-0 flex-1 flex-col", visible ? "flex" : "hidden")}>
        <header className="flex shrink-0 justify-center px-4 py-2">
          <Button type="button" variant="ghost" size="sm" className="atom-identity" aria-expanded={props.detailsOpen}
            aria-controls="atom-details" aria-label={`Toggle details for ${atom.name}`} onClick={props.onToggleDetails}>
            <AtomAvatar look={atom.look} size={24} presence={presence} />
            <span className="truncate">{atom.name}</span>
          </Button>
        </header>
        <div className="flex min-h-0 flex-1 flex-col">{props.chat(atom)}</div>
        {waiting.length > 0 && (
          <div role="status" className="mx-auto mb-2 w-full max-w-3xl px-4">
            <div className="rounded-xl border border-border bg-card px-3 py-2 shadow-(--shadow-card)">
              <p className="mb-1 text-ui font-medium">Waiting on you</p>
              {/* `minmax(0, 1fr)`, not the implicit `auto` track: a nowrap title
                  gives the row a min-content of its full length, and an `auto`
                  track grows to it past the card whatever `truncate` says. */}
              <ul className="grid grid-cols-[minmax(0,1fr)] gap-0.5">
                {waiting.map((t) => (
                  <li key={t.item.sessionId} className="min-w-0">
                    <button
                      {...OPENS_TAB}
                      type="button"
                      className="flex w-full min-w-0 items-center gap-2 rounded-md px-1.5 py-1 text-left text-ui hover:bg-muted/50"
                      onClick={() => props.onOpenSession(t.item.sessionId)}
                    >
                      <span className="size-1.5 shrink-0 rounded-full bg-accent-command" />
                      <span className="min-w-0 flex-1 truncate" onPointerEnter={titleIfTruncated}>{t.item.title}</span>
                      <span className="shrink-0 text-muted-foreground">Open</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        )}
        {visible && <div className="atom-composer shrink-0">{props.composer(atom)}</div>}
      </section>
      {/* One composer at a time: off Chat it moves into the floating card,
          inside the same conversation context, so its draft carries over. */}
      {!visible && !suspended && props.floating?.(atom)}
    </AtomConversation>
  );
}

const storedPreview = (events: AgentEvent[], session: unknown) => (session ? atomPreview(events) : undefined);

/// An Atom's newest line, read from its own transcript in the store so an event
/// re-renders this one row. `preview` stands in where the store holds nothing —
/// a demo's faked Atoms.
function AtomPreview({ sessionId, preview, fallback }: {
  sessionId: string; preview?: (sessionId: string) => string | undefined; fallback: string;
}) {
  const stored = useSessionDerived(sessionId, storedPreview);
  return <>{stored || preview?.(sessionId) || fallback}</>;
}
