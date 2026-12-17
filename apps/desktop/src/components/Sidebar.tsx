import { useWorkspacePreview } from "@/components/WorkspacePreview";
import { Cog6ToothIcon } from "@heroicons/react/16/solid";
import { HoverCard } from "radix-ui";
import { memo, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  Archive,
  ArchiveRestore,
  Circle,
  CircleDashed,
  Clock3,
  Ellipsis,
  GitBranchPlus,
  FolderMinus,
  Unlink,
  Pin,
  Plus,
  Trash2,
  Undo2,
} from "lucide-react";
import ThreadHeader from "@/components/sidebar/ThreadHeader";
import { RowAge, ThreadContent, ThreadGrip, ThreadPull } from "@/components/sidebar/ThreadContent";
import type { ThreadView } from "@/hooks/useThreadView";
import type { BranchMark } from "@/lib/pr";
import { useSessionDerived } from "@/lib/sessionStore";
import { atomPreview } from "@/components/atoms/types";
import { ThreadActions, ThreadMenuItems, UnavailableThreadActions } from "@/components/sidebar/ThreadActions";
import ProfileSwitcher from "@/components/ProfileSwitcher";
import EditProjectDialog, { type ProjectEdit } from "@/components/sidebar/EditProjectDialog";
import { describeMachine } from "@/components/projects/Machine";
import ProjectRow from "@/components/sidebar/ProjectRow";
import { ScrollingTitle, SessionCard } from "@/components/sidebar/SessionHover";
import { useWarmHoverCard } from "@/hooks/useWarmHoverCard";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { byMachineName, machinesOf, sharedProject } from "@/lib/projectMachines";
import { projectOf } from "@/lib/projectFolders";
import { useDragReorder } from "@/hooks/useDragReorder";
import { useLocalStorage } from "@/hooks/useLocalStorage";
import {
  draftRuns,
  isNested,
  MORE_STEP,
  PROJECT_ROWS,
  projectMark,
  sessionGroups,
  shownRows,
  type SessionListRow,
} from "@/lib/sessionGroups";
import type { ProfileAppearances } from "@/lib/profileAppearance";
import Orb from "@/components/Orb";
import CrewAvatar from "@/components/CrewAvatar";

import PrStateIcon from "@/components/PrStateIcon";
import UpdateRow from "@/components/UpdateRow";
import PanelLeftIcon from "@/components/icons/PanelLeftIcon";
import { Button } from "@/components/ui/button";
import { DropdownMenuClass } from "@/components/ui/dropdown-menu";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import ShortcutKeys from "@/components/ShortcutKeys";
import { SidebarSearch, sidebarRow } from "@/components/layout/SidebarSearch";
import { Kbd } from "@/components/ui/kbd";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { draftTitle, type Draft } from "@/hooks/useDrafts";
import { burstConfetti } from "@/lib/confetti";
import { crewAvatarState } from "@/lib/crewAvatars";
import type { ManualCheck } from "@/hooks/useUpdater";
import { startSessionDrag, type DropTarget } from "@/lib/dragSession";
import { basename, isToday, relativeTime } from "@/lib/format";
import { groupName, type SplitGroup } from "@/lib/groups";
import { sessionBranch } from "@/lib/pr";
import { serverConnected, serverName, useServers } from "@/lib/servers";
import OfflineMark from "@/components/sidebar/OfflineMark";
import { offlineOf, type Offline } from "@/lib/wake";
import { LOCAL, readablePath, serverOfPath } from "@/lib/transport";
import { useSidebarResize } from "@/components/ResizeHandle";
import { useJumpDigit } from "@/lib/digitChords";
import { cn } from "@/lib/utils";
import type {
  Project,
  SessionIndexItem,
  SessionStatus,
  UpdateStatus,
} from "@/types/events";

/// The sidebar's search field. Named so ⌘F can reach it from `App`: the chord
/// has to work with the sidebar collapsed, so it lives up there, and `autoFocus`
/// only covers the field being *mounted* by that same press.
export const SEARCH_INPUT_ID = "sidebar-search";

/// Which projects the sidebar has open, by primary path.
const CLOSED_PROJECTS_KEY = "ade.closedProjects";

type SidebarProps = {
  threads: ThreadView;
  onTransform?: (item: SessionIndexItem) => void;
  onOpenTab?: (id: string) => void;
  onError?: (error: string) => void;
  onMarkAllRead?: () => void;
  hero?: React.ReactNode;
  cloudTasks?: React.ReactNode;
  // Already scoped to the space and to `search` by the caller, so the list and
  // the ⌘⇧↑/↓ walk step through exactly the same rows.
  items: SessionIndexItem[];
  // The live search query. Owned by the caller, because the list it narrows is
  // the caller's — the ⌘⇧↑/↓ walk reads the same array, and a query kept in here
  // would leave the shortcut stepping rows the sidebar no longer draws.
  search: string;
  onSearchChange: (query: string) => void;
  /// Whether the search row is drawn as an input rather than as its button.
  /// Apart from the query itself, since an empty input and the button look the
  /// same and this is only about where the caret is — and owned by the caller
  /// because ⌘F has to open it from a *collapsed* sidebar, which is not
  /// mounted.
  searchOpen: boolean;
  onSearchOpenChange: (open: boolean) => void;
  // The live status of every session the app has heard about this run. Wins over
  // the item's own field, which is only as fresh as the last list fetch.
  statusBySession: Record<string, SessionStatus>;
  // Sessions standing still behind a permission request or a question. Kept
  // apart from `statusBySession` rather than folded into it: the backend's
  // status machine still reads these as `in_progress`, and it is right to —
  // the turn is open, it is only the agent that has stopped.
  askingSessions: Set<string>;
  /// The pull request this session's branch is marked with — open, draft or
  /// merged — or nothing. A lookup rather than a field on the item, because
  /// pull requests are read per repo and the index knows nothing about them.
  prFor: (repoPath: string, branch: string | null) => BranchMark | undefined;
  selectedSessionId: string | null;
  collapsed: boolean;
  /// Drawn as the rail's hover card over the content rather than docked
  /// beside it: claims no width from the other panes and cannot be resized.
  floating?: boolean;
  onSelect: (sessionId: string) => void;
  /// See `SessionRow`'s own.
  onPrefetch?: (sessionId: string) => void;
  /// The split groups of the active space, drawn as runs of their own ahead
  /// of everything else. Each holds only sessions in `items`.
  groups: SplitGroup[];
  /// A row dropped on the transcript column: `anchor` is the session it landed
  /// beside. Unused in the settled list, where nothing is dragged.
  onDropSession: (target: DropTarget, dropped: string) => void;
  onNewSession: () => void;
  /// Saved tasks not yet started, scoped by the caller like `items`. Drawn in
  /// the drafts view alone, grouped under their projects.
  drafts: Draft[];
  /// The list shows drafts in place of sessions — a view of its own, like
  /// settled, rather than rows mixed into the live list.
  draftsShown: boolean;
  onToggleDrafts: () => void;
  /// The draft the new-task composer is showing, lit like a selected row.
  openDraftId: string | null;
  onOpenDraft: (id: string) => void;
  onDeleteDraft: (id: string) => void;
  onSetFlags: (
    sessionId: string,
    flags: { archived?: boolean; pinned?: boolean; aside?: boolean },
  ) => Promise<void>;
  onFork: (sessionId: string, worktree: boolean) => Promise<void>;
  /// Opens Automations with the editor filled in from this session.
  onAutomate?: (sessionId: string) => void;
  onDelete: (sessionId: string) => Promise<void>;
  onDetach: (sessionId: string) => Promise<void>;
  /// Puts the unread mark back on a session the reader has already read, so it
  /// rejoins the Completed run.
  onMarkUnread: (sessionId: string) => void;
  /// Which side the rows handed down are from — the side the index was read
  /// for, never the side the toggle was last pressed to. The two differ for the
  /// length of a fetch, and drawing this list by the other one's rules re-keys
  /// almost every row into a run that did not exist: see `archivedShown` in
  /// [`useSessions`].
  archivedShown: boolean;
  /// What the toggle has been set *to*, which moves on the press where
  /// `archivedShown` waits for the read that follows it.
  ///
  /// The toggle's own glyph and label are the only things that read it, and
  /// they have to: the list cannot move until its rows arrive, so with the
  /// control waiting too a press changed nothing on screen for the length of a
  /// fetch and a 499-row mount, which reads as a press that did not register.
  /// Anything else reading it is the remount `archivedShown` exists to avoid.
  archivedRequested: boolean;
  onToggleArchived: () => void;
  /// Already narrowed to the active space by the caller, like `items` — so
  /// everything below reads one list and the filter, the headings and the rows
  /// cannot disagree about which projects exist.
  projects: Project[];
  /// `null` is every project, whatever space it is filed under.
  space: string | null;
  profiles: string[];
  profileAppearances: ProfileAppearances;
  onProfileChange: (name: string | null) => void;
  /// Starts a new task with the composer's project picker already on this
  /// project, from the project row's pencil.
  onNewSessionInProject: (projectPath: string) => void;
  /// The Edit project dialog's save. Throws, so the dialog can say why.
  onUpdateProject: (path: string, edit: ProjectEdit, opened: Project) => Promise<void>;
  onMoveProject: (path: string, target: string) => Promise<void> | void;
  onSetProjectPinned: (path: string, pinned: boolean) => void;
  onRemoveProject: (path: string) => void;
  /// Settles every chat named, from a project's menu.
  onArchiveChats: (sessionIds: string[]) => void;
  /// The chats on screen, in order, whenever they change; `null` once the
  /// sidebar unmounts. Closed projects and Show more hide rows the full order
  /// still holds, and the jump digits must number only what can be seen.
  onVisibleRows?: (sessionIds: string[] | null) => void;
  updateStatus: UpdateStatus | null;
  updateManual: ManualCheck;
};

export { filterSessions, isNested, sessionUnits, sortSessions } from "@/lib/sessionGroups";

/// Sidebar toggle. Lives outside `Sidebar` because a collapsed sidebar renders
/// nothing at all — the button has to survive its own pane disappearing, so the
/// app header owns it and its y position never moves.
export function SidebarToggle({ onToggle, expanded }: { onToggle: () => void; expanded?: boolean }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {/* Held back at rest — it's chrome, not content — and brought to full
            strength under the cursor. */}
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={onToggle}
          aria-label="Toggle sidebar"
          aria-expanded={expanded}
          // The chat tab's mark colour, open or shut: the pane itself says
          // which, and a strength flip read backwards on a sidebar kept open.
          className="text-muted-foreground transition-colors hover:text-foreground active:not-aria-[haspopup]:translate-y-0"
        >
          <PanelLeftIcon className="size-4" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="right">
        Toggle Sidebar
        <ShortcutKeys ids={["sidebar.toggle"]} />
      </TooltipContent>
    </Tooltip>
  );
}

/// Opens the settings page.
///
/// At the rail's foot beside usage: settings are app-wide, and every control in
/// the sidebar scopes the list under it.
export function SettingsButton({ onOpen, current = false, onHover }: { onOpen: () => void; current?: boolean; onHover?: (over: boolean) => void }) {
  return (
    <Tooltip open={onHover ? false : undefined}>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          onPointerEnter={(e) => e.pointerType !== "touch" && onHover?.(true)}
          onPointerLeave={() => onHover?.(false)}
          onClick={onOpen}
          aria-label="Settings"
          aria-current={current ? "page" : undefined}
          className={cn(
            "size-9 text-muted-foreground transition-none hover:bg-sidebar-accent/50 hover:text-foreground active:not-aria-[haspopup]:translate-y-0 dark:hover:bg-sidebar-accent/50",
            current && "bg-sidebar-accent text-foreground hover:bg-sidebar-accent dark:hover:bg-sidebar-accent",
          )}
        >
          <Cog6ToothIcon className="size-4.5" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="right">
        Settings
        <ShortcutKeys ids={["settings"]} />
      </TooltipContent>
    </Tooltip>
  );
}

/// What the dev badge says for a given branch.
///
/// On `main` it stays bare: that is the common case, and naming the default
/// branch is a word the reader skips every time to reach the one that matters.
/// A worktree's branch is already `worktree-<name>`, so the prefix goes and the
/// badge names the tree the way the sidebar and `carbon ls` do — stripped after
/// the `main` test, or a tree named `main` would read as no branch at all.
function devBadgeLabel(branch: string | null): string {
  if (branch === null || branch === "" || branch === "main") return "Dev";
  return `Dev · ${branch.replace(/^worktree-/, "")}`;
}

/// Marks a dev build so it can't be mistaken for the installed app, and names
/// the checkout it runs from — with several worktrees open, two dev builds are
/// otherwise identical.
///
/// Gated on `import.meta.env.DEV`, which Vite folds to a constant, so this
/// component and the branch it reads both drop out of a production bundle.
///
/// Muted, and at the sidebar's bottom edge: it marks the build rather than
/// offering anything to act on, so it belongs with the standing information and
/// not beside the app's name, and the orange it wore made the corner's quietest
/// fact its loudest. One line — a long branch truncates rather than pushing the
/// row, with `title` restoring it.
function DevBadge() {
  return (
    <div
      title={__DEV_BRANCH__ ?? undefined}
      className="shrink-0 truncate px-3.5 pb-2 font-mono text-[10px] leading-none text-muted-foreground/60"
    >
      {devBadgeLabel(__DEV_BRANCH__)}
    </div>
  );
}

/// How long a project's chats take to fold open and shut. Must match the
/// `sidebar-fold-*` animations in App.css.
const FOLD_IN_MS = 340;
const FOLD_OUT_MS = 260;

export default function Sidebar({
  threads,
  onTransform,
  onOpenTab,
  onError,
  onMarkAllRead,
  hero,
  cloudTasks,
  items,
  search,
  onSearchChange,
  searchOpen,
  onSearchOpenChange,
  statusBySession,
  askingSessions,
  prFor,
  selectedSessionId,
  collapsed,
  floating = false,
  onSelect,
  onPrefetch,
  groups: splits,
  onDropSession,
  onNewSession,
  onSetFlags,
  onFork,
  onAutomate,
  onDelete,
  onMarkUnread,
  archivedShown,
  archivedRequested,
  onToggleArchived,
  projects,
  space,
  profiles,
  profileAppearances,
  onProfileChange,
  onDetach,
  onNewSessionInProject,
  onUpdateProject,
  onMoveProject,
  onSetProjectPinned,
  onRemoveProject,
  onArchiveChats,
  onVisibleRows,
  updateStatus,
  updateManual,
  drafts,
  openDraftId,
  onOpenDraft,
  onDeleteDraft,
  draftsShown,
  onToggleDrafts,
}: SidebarProps) {
  const { style, handle } = useSidebarResize({ reserveChatSpace: !collapsed && !floating });

  // Rows are memoized, and App hands these down freshly made on every render —
  // which is every event from every session — so rows get handlers that never
  // change and call whatever the newest props are. Each runs on a click or a
  // drag, never during render, so reading the ref there is always current.
  const latest = useRef({ onSelect, onPrefetch, onSetFlags, onFork, onAutomate, onDelete, onDetach, onMarkUnread, onDropSession });
  latest.current = { onSelect, onPrefetch, onSetFlags, onFork, onAutomate, onDelete, onDetach, onMarkUnread, onDropSession };
  const rowHandlers = useMemo(() => ({
    onSelect: (sessionId: string) => latest.current.onSelect(sessionId),
    onPrefetch: (sessionId: string) => latest.current.onPrefetch?.(sessionId),
    onSetFlags: (sessionId: string, flags: Parameters<SidebarProps["onSetFlags"]>[1]) =>
      latest.current.onSetFlags(sessionId, flags),
    onFork: (sessionId: string, worktree: boolean) => latest.current.onFork(sessionId, worktree),
    onAutomate: (sessionId: string) => latest.current.onAutomate?.(sessionId),
    onDelete: (sessionId: string) => latest.current.onDelete(sessionId),
    onDetach: (sessionId: string) => latest.current.onDetach(sessionId),
    onMarkUnread: (sessionId: string) => latest.current.onMarkUnread(sessionId),
    onDragStart: (e: React.PointerEvent<HTMLDivElement>, item: SessionIndexItem) =>
      startSessionDrag(e, item.sessionId, item.title, latest.current.onDropSession),
  }), []);

  // The settled list is a history, so it asks for no live reading: nothing
  // there leads as pinned or sinks as set aside. See [`LiveSessions`].
  const live = useMemo(
    () => (archivedShown ? undefined : { statusBySession, asking: askingSessions }),
    [archivedShown, statusBySession, askingSessions],
  );
  const { grouping, density, filter } = threads;
  const searching = search.trim() !== "" || (!archivedShown && filter !== "All");
  const byProject = grouping.groupBy === "Projects";
  // No split runs in the settled list. A project with no chats is drawn only in
  // the live list, where it is a way in to a new chat.
  const groups = useMemo(
    () => sessionGroups(items, projects, live, archivedShown ? [] : splits, !archivedShown && !searching, grouping),
    [items, projects, live, archivedShown, splits, searching, grouping],
  );
  const rowCount = useMemo(
    () => groups.reduce((n, group) => n + group.rows.length, 0),
    [groups],
  );

  // Which projects are closed, by primary path, `""` being Other. Closed is
  // what gets stored so a project starts open, and the first launch on this
  // sidebar shows chats rather than a column of folded names. Remembered
  // across launches, and shared by the live and settled lists.
  const [closedList, setClosedList] = useLocalStorage<string[]>(CLOSED_PROJECTS_KEY, []);
  const closedSet = useMemo(() => new Set(closedList), [closedList]);
  const setOpen = (key: string, open: boolean) =>
    setClosedList((list) => (open ? list.filter((k) => k !== key) : list.includes(key) ? list : [...list, key]));
  // How many rows each open project shows. In memory: closing a project resets
  // it, and a launch starts every project short.
  const [limits, setLimits] = useState<Record<string, number>>({});
  // A project mid-fold, by key. Only a toggle animates, so chats arriving on
  // launch or a reveal on selection draw in place. Closing keeps the rows drawn
  // until they have shrunk away, so the limit resets only once they are gone.
  const [folds, setFolds] = useState<Record<string, "in" | "out">>({});
  const foldTimers = useRef(new Map<string, number>());
  useEffect(() => () => foldTimers.current.forEach((t) => window.clearTimeout(t)), []);
  const toggle = (key: string) => {
    const open = closedSet.has(key);
    setOpen(key, open);
    setFolds((f) => ({ ...f, [key]: open ? "in" : "out" }));
    window.clearTimeout(foldTimers.current.get(key));
    foldTimers.current.set(
      key,
      window.setTimeout(() => {
        foldTimers.current.delete(key);
        setFolds(({ [key]: _, ...rest }) => rest);
        if (!open) setLimits(({ [key]: _, ...rest }) => rest);
      }, open ? FOLD_IN_MS : FOLD_OUT_MS),
    );
  };

  // Selecting a chat in a closed project opens it, so ⌘⇧↑/↓ or a notice never
  // lands on a row nobody can see. Once per selection: the reader closing that
  // project again is a choice that has to stick. Keyed on the rows too, since a
  // new session is selected before its row reaches the index.
  const revealed = useRef<string | null>(null);
  useEffect(() => {
    if (!byProject) {
      revealed.current = null;
      return;
    }
    if (!selectedSessionId || revealed.current === selectedSessionId) return;
    const group = groups.find((g) => g.kind !== "group" && g.rows.some((r) => r.item.sessionId === selectedSessionId));
    if (!group || group.kind === "group") return;
    revealed.current = selectedSessionId;
    setOpen(group.kind === "project" ? group.project.path : "", true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedSessionId, groups, byProject]);

  const projectRows = groups.filter((g) => g.kind === "project");
  const reorder = useDragReorder(
    projectRows,
    (g) => g.project.path,
    (g, _, to) => onMoveProject(g.project.path, projectRows[to].project.path),
  );
  const { list: listRef, drag } = reorder;
  // Overlay scrollbars (macOS "Automatic") reserve no gutter, so the list
  // needs right padding of its own. Measured when the list mounts, which a
  // collapsed sidebar defers since it renders nothing.
  const [noGutter, setNoGutter] = useState(false);
  useLayoutEffect(() => {
    const el = listRef.current;
    if (el) setNoGutter(el.offsetWidth === el.clientWidth);
  }, [collapsed]);
  useEffect(() => {
    listRef.current?.scrollTo({ top: 0 });
  }, [archivedRequested, space, draftsShown, grouping.groupBy, filter]);

  // Read for the re-render alone: a server dropping or coming back moves the
  // dimming on its rows and projects.
  const servers = useServers();
  /// What a remote project's heading says while its server cannot answer —
  /// "waking…", "wakes on start", a failed wake with its reason — or null.
  const offline = (path: string): Offline | null => {
    const id = serverOfPath(path);
    return serverConnected(id) ? null : (offlineOf(servers.find((s) => s.id === id)) ?? { note: "disconnected", reason: null });
  };
  const serverLabel = (path: string) =>
    serverOfPath(path) !== LOCAL ? serverName(serverOfPath(path)) : null;

  const [editing, setEditing] = useState<Project | null>(null);
  const [unlinking, setUnlinking] = useState<Project | null>(null);
  const remove = (project: Project) => {
    if (machinesOf(project).length > 1) setUnlinking(project);
    else onRemoveProject(project.path);
  };
  const statusOf = (item: SessionIndexItem) => statusBySession[item.sessionId] ?? item.status;

  // A filtered list that comes up empty is a different fact from an empty app,
  // and saying "No tasks yet" over a search reads as data loss.
  const emptyText = draftsShown
    ? searching
      ? `No drafts matching "${search.trim()}".`
      : space
        ? `No drafts in ${space}.`
        : "No drafts yet."
    : searching
      ? search.trim() ? `No threads matching "${search.trim()}".` : "No matching threads."
      : space
        ? archivedShown
          ? `Nothing settled in ${space}.`
          : `No threads in ${space}.`
        : archivedShown
          ? "Nothing settled yet."
          : "No threads yet.";

  const workspacePreview = useWorkspacePreview();
  // Filled by `sessionRow` as this render draws rows, read after it commits.
  const visible = useRef<string[]>([]);
  const reported = useRef<string | null>(null);
  useEffect(() => {
    const key = visible.current.join(" ");
    if (key === reported.current) return;
    reported.current = key;
    onVisibleRows?.(visible.current);
  });
  useEffect(() => () => onVisibleRows?.(null), []); // eslint-disable-line react-hooks/exhaustive-deps

  const sessionRow = (
    { item, depth, guides, opens }: SessionListRow,
    aside: boolean,
    // A row shrinking out of a closing project is no longer one ⌘⇧↑/↓ can reach.
    listed = true,
  ) => {
    if (listed) visible.current.push(item.sessionId);
    return (
    <SessionRow
      key={item.sessionId}
      item={item}
      jumpSlot={workspacePreview && listed && visible.current.length <= 10 ? visible.current.length - 1 : undefined}
      detailed={density === "Detailed"}
      grouped={grouping.groupBy !== "None"}
      depth={depth}
      guides={guides}
      opens={opens}
      status={statusOf(item)}
      asking={askingSessions.has(item.sessionId)}
      pr={prFor(item.projectPath, sessionBranch(item))}
      active={item.sessionId === selectedSessionId}
      // The settled list is a history, and the question asked of it is "what
      // did I finish today" — so everything older is held back rather than
      // filtered out. A row on a server that dropped stays listed — its agent
      // is still running there — and fades with its project.
      faded={(archivedShown && !isToday(item.modified)) || !!offline(item.cwd)}
      aside={!archivedShown && (aside || Boolean(item.aside))}
      // Nothing refreshes marks over here: the archived view asks for no
      // repos, so its rows draw from a cache nothing will update.
      marksLive={!archivedShown}
      nested={isNested(item, items)}
      // A pin only places a nest's root, so on a child it would move nothing.
      inheritsPin={depth > 0 && !item.pinned}
      onSelect={rowHandlers.onSelect}
      onPrefetch={onPrefetch && rowHandlers.onPrefetch}
      onDragStart={!archivedShown ? rowHandlers.onDragStart : undefined}
      onSetFlags={rowHandlers.onSetFlags}
      onFork={rowHandlers.onFork}
      onAutomate={onAutomate && rowHandlers.onAutomate}
      onDelete={rowHandlers.onDelete}
      onDetach={rowHandlers.onDetach}
      onMarkUnread={rowHandlers.onMarkUnread}
      project={projectOf(projects, item.projectPath) ?? null}
      server={serverLabel(item.cwd)}
    />
    );
  };

  const list = (): React.ReactNode[] => {
    if (draftsShown) {
      return draftRuns(drafts, projects).flatMap((run, index) => {
        const key = run.project?.path ?? "";
        return [
          index > 0 && <div key={`gap ${key}`} aria-hidden className="h-4 shrink-0" />,
          <HeadingRow
            key={`heading ${key}`}
            label={run.project ? run.project.name : "Other"}
            onClick={run.project ? () => onNewSessionInProject(run.project!.path) : undefined}
            server={run.project && machinesOf(run.project).length === 1 ? serverLabel(run.project.path) : null}
            offline={run.project && machinesOf(run.project).length === 1 ? offline(run.project.path) : null}
          />,
          ...run.drafts.map((draft) => (
            <DraftRow
              key={draft.id}
              draft={draft}
              active={draft.id === openDraftId}
              onOpen={onOpenDraft}
              onDelete={onDeleteDraft}
            />
          )),
        ];
      });
    }

    // One flat list of siblings rather than a fragment per run, so a row keeps
    // its key when it moves between runs: under a fragment it remounted,
    // closing an open menu and re-running the active row's `scrollIntoView`.
    // Keep the drop in place while the pin saves, until fresh groups arrive.
    const pending = reorder.shown !== projectRows && reorder.shown.length === projectRows.length
      && reorder.shown.every((g) => projectRows.includes(g));
    let nextProject = 0;
    return groups.flatMap((run, index) => {
      const i = run.kind === "project" ? nextProject++ : -1;
      const group = pending && i >= 0 ? reorder.shown[i] : run;
      if (group.kind === "group") {
        return [
          index > 0 && <div key={`gap group ${group.id}`} aria-hidden className="h-4 shrink-0" />,
          <HeadingRow key={`heading group ${group.id}`} label={groupName(group)} />,
          ...group.rows.map((row) => sessionRow(row, false)),
          <div key={`after group ${group.id}`} aria-hidden className="h-4 shrink-0" />,
        ];
      }

      if (group.kind === "folder" || (group.kind === "other" && !byProject)) {
        const key = group.kind === "folder" ? `folder ${group.name}` : "threads";
        const shown = searching ? group.rows : shownRows(group.rows, limits[key] ?? MORE_STEP * 2, selectedSessionId);
        return [
          group.kind === "folder" && <HeadingRow key={key} label={group.name || "No folder"} />,
          ...shown.map((row, at) => sessionRow(row, at >= group.asideFrom)),
          shown.length < group.rows.length && (
            <button key={`more ${key}`} type="button"
              onClick={() => setLimits(l => ({ ...l, [key]: shown.length + MORE_STEP }))}
              className="min-h-7 shrink-0 px-2 text-left text-ui text-muted-foreground hover:text-foreground">
              Show more
            </button>
          ),
        ];
      }

      const project = group.kind === "project" ? group.project : null;
      const key = project?.path ?? "";
      // A search opens every project holding a match, all of it.
      const open = searching || !closedSet.has(key);
      const fold = searching ? undefined : folds[key];
      // A closing project keeps drawing its chats until they have shrunk away.
      const drawn = open || fold === "out";
      // The chats fold as one block, not row by row: rows growing each on their
      // own clipped every label at once. Wrapper and inner list are there
      // mid-fold or not, so a fold starting or ending never remounts a row.
      const folding = fold === "in" ? "sidebar-fold-in" : fold === "out" ? "sidebar-fold-out" : undefined;
      const shown = !drawn
        ? []
        : searching
          ? group.rows
          : shownRows(group.rows, limits[key] ?? PROJECT_ROWS, selectedSessionId);
      const hidden = group.rows.length - shown.length;
      const settleable = group.rows.filter(
        ({ item }) => !item.archived && statusOf(item) !== "in_progress",
      );

      const held = drag?.from === i;
      const canMove = project && projectRows.length > 1;
      return [
        <div
          key={`project ${key}`}
          data-project-row={project ? "" : undefined}
          style={drag && project ? { transform: reorder.offset(i) } : undefined}
          className={cn(
            "flex shrink-0 flex-col gap-px",
            drag && project && !held && "transition-transform duration-150 ease-out",
            held && "relative z-10 rounded-md bg-popover shadow-md ring-1 ring-hairline backdrop-blur-xl",
          )}
        >
          <ProjectRow
            detailed={density === "Detailed"}
            onDragStart={canMove ? (e) => reorder.start(e, i, {
              rowSelector: ":scope > [data-project-row]",
              suppressClick: true,
            }) : undefined}
            dropPinned={held ? projectRows[drag.to]?.project.pinned : undefined}
            project={project}
            machines={project ? machinesOf(project).map((p) => describeMachine(p.path, servers))
              .sort((a, b) => byMachineName(serverOfPath(a.path), serverOfPath(b.path), serverName)) : []}
            label={project ? project.name : "Other"}
            server={project ? serverLabel(project.path) : null}
            offline={project && machinesOf(project).length === 1 ? offline(project.path) : null}
            open={open}
            onToggle={() => toggle(key)}
            mark={archivedShown ? null : projectMark(group.rows, statusOf, askingSessions)}
            chats={group.rows.length}
            actions={
              project
                ? {
                    onNewChat: () => onNewSessionInProject(project.path),
                    onEdit: () => setEditing(sharedProject(project)),
                    onTogglePin: () => onSetProjectPinned(project.path, !project.pinned),
                    onArchiveChats:
                      !archivedShown && settleable.length
                        ? () => onArchiveChats(settleable.map(({ item }) => item.sessionId))
                        : undefined,
                    onRemove: () => remove(project),
                  }
                : undefined
            }
          />
          {drawn && (
            <div className={cn("shrink-0", folding)} inert={!open}>
              <div className="flex flex-col gap-px">
                {shown.map((row) => (
                  <div key={row.item.sessionId} className={density === "Compact" ? "pl-6" : undefined}>
                    {sessionRow(row, group.rows.indexOf(row) >= group.asideFrom, open)}
                  </div>
                ))}
                {group.rows.length === 0 && (
                  <p className="flex min-h-7 items-center pl-8 text-ui text-muted-foreground/60">No chats yet</p>
                )}
                {hidden > 0 && (
                  <button
                    type="button"
                    onClick={() => setLimits((l) => ({ ...l, [key]: shown.length + MORE_STEP }))}
                    className="flex min-h-7 w-full cursor-pointer items-center rounded-md pl-8 text-left text-ui text-muted-foreground/60 hover:text-muted-foreground"
                  >
                    Show more
                  </button>
                )}
                <div aria-hidden className="h-2 shrink-0" />
              </div>
            </div>
          )}
        </div>,
      ];
    });
  };

  // Collapsed is nothing at all, not a rail. The toggle moves to the app header
  // in that state, which is the one row present either way.
  visible.current = [];
  if (collapsed) return null;

  const rows = list();

  const sidebar = (
    <aside className="relative flex shrink-0 flex-col" style={style}>
      {!floating && handle}
      {/* `px-1.5` on the buttons rather than `size="sm"`'s `px-2.5`, so their
          icons land on the same 12px inset as the toggle above. Drawn as
          session rows, so the pane reads as one list. */}
      {hero}
      <div className={cn("flex flex-col gap-px px-2", !hero && "pt-3", hero && !searchOpen && "hidden")}>
        {!hero && <Button
          variant="ghost"
          size="sm"
          onClick={onNewSession}
          className={sidebarRow}
        >
          <Plus />
          New Task
          <ShortcutKeys ids={["session.new"]} className="ml-auto" />
        </Button>}

        <SidebarSearch focusOnMount={!floating} open={searchOpen} onOpenChange={onSearchOpenChange} value={search}
          onChange={onSearchChange} id={SEARCH_INPUT_ID} label="Search tasks" />
      </div>

      <ThreadHeader view={threads} drafts={draftsShown} settled={archivedRequested}
        onNew={onNewSession} onDrafts={onToggleDrafts} onSettled={onToggleArchived}
        onRead={onMarkAllRead}
        onSearch={() => {
          onSearchOpenChange(true);
          requestAnimationFrame(() => document.getElementById(SEARCH_INPUT_ID)?.focus());
        }}
        onAll={() => {
          if (draftsShown) onToggleDrafts();
          else if (archivedRequested) onToggleArchived();
          threads.setFilter("All");
          onSearchChange("");
          onSearchOpenChange(false);
        }}
      />

      {/* With classic scrollbars the reserved gutter is the right-hand spacing,
          and the rows balance the track's extra width with `pr-0.5`. Overlay
          scrollbars reserve none, so the list takes `pr-2` to match above. */}
      <ThreadActions grouping={grouping} onTransform={onTransform} onOpenTab={onOpenTab} onError={onError}>
        <div
          ref={listRef}
          className={cn(
            "scrollbar-overlay flex min-h-0 flex-1 flex-col gap-px overflow-y-auto pb-3 pl-2",
            noGutter ? "pr-2" : "pr-0",
          )}
        >
          {!draftsShown && !archivedShown && cloudTasks}
          {rows.every((r) => !r) ? cloudTasks && !draftsShown && !archivedShown ? null : (
            <p className="px-2 py-6 text-ui text-muted-foreground">{emptyText}</p>
          ) : (
            rows
          )}

          {!draftsShown && !archivedShown && splits.length > 0 && rowCount > 1 && (
            <div className="flex min-h-7 items-center justify-between pr-0.5 pl-2 text-ui text-muted-foreground/60">
              Switch groups
              <ShortcutKeys ids={["group.prev", "group.next"]} className={HINT_KEYS} />
            </div>
          )}
        </div>
      </ThreadActions>

      <UpdateRow
        status={updateStatus}
        manual={updateManual}
      />

      {profiles.length > 0 && <ProfileSwitcher profiles={profiles} appearances={profileAppearances} value={space} onChange={onProfileChange} />}

      {/* Under the update row, and last in the column: both are standing
          information, and this is the half nobody is waiting on. */}
      {import.meta.env.DEV && <DevBadge />}

      <Dialog open={!!unlinking} onOpenChange={(open) => !open && setUnlinking(null)}>
        {unlinking && <DialogContent>
          <DialogTitle>Unlink a machine from {unlinking.name}</DialogTitle>
          <DialogDescription>Choose one attachment to remove. Files and chats stay on that machine.</DialogDescription>
          <div className="space-y-0.5">
            {machinesOf(unlinking).map(({ path }) => (
              <div key={path} className="flex items-center gap-2 text-ui">
                <span className="font-medium">{serverName(serverOfPath(path))}</span>
                <span className="flex-1 truncate text-muted-foreground" title={readablePath(path)}>{readablePath(path)}</span>
                <Button size="sm" variant="outline" disabled={!serverConnected(serverOfPath(path))}
                  onClick={() => { onRemoveProject(path); setUnlinking(null); }}>Unlink</Button>
              </div>
            ))}
          </div>
        </DialogContent>}
      </Dialog>
      <EditProjectDialog
        project={editing}
        onOpenChange={(open) => !open && setEditing(null)}
        onSave={(path, edit) => onUpdateProject(path, edit, editing!)}
        onRemove={() => editing && remove(editing)}
      />
    </aside>
  );
  return hero ? <DropdownMenuClass.Provider value="workspace-menu">{sidebar}</DropdownMenuClass.Provider> : sidebar;
}

/// Held back from the stock keycap: everywhere else a `Kbd` labels a control
/// the eye is already on, but in a hint row it is the row, so the default fill
/// makes a hint the loudest thing in the list.
const HINT_KEYS = "[&_kbd]:bg-muted/40 [&_kbd]:text-muted-foreground/60";

/// A group heading, and where the group is a project, the button that starts a
/// task in it. The plus only appears under the cursor: the row is a label first
/// and every heading carrying one at rest would draw more chrome than the
/// sessions beneath it.
function HeadingRow({
  onClick,
  label,
  server = null,
  offline = null,
}: {
  onClick?: () => void;
  label: string;
  /// A remote project's server, drawn as a dimmer `-name` suffix so a
  /// hyphenated project still reads as two parts. Null for this Mac's.
  server?: string | null;
  /// Why the server cannot answer, drawn after the label. Null while it can.
  offline?: Offline | null;
}) {
  // `pr-0.5` is the session rows' own right inset, so the plus lands under their
  // timestamps rather than short of them.
  const shared = cn(
    "flex min-h-6 items-center truncate pr-0.5 pl-2 text-ui text-muted-foreground/70",
    offline && "opacity-50",
  );
  const text = (
    <span className="truncate">
      {label}
      {server !== null && <span className="text-muted-foreground/40">-{server}</span>}
    </span>
  );
  const mark = offline && <OfflineMark offline={offline} focusable={false} className="ml-2" />;
  // The mark sits inside a button, so the button carries the wake's message.
  const reasonId = useId();
  const reason = offline?.reason && <span id={reasonId} className="sr-only">{offline.reason}</span>;

  if (!onClick) {
    return (
      <div className={shared}>
        {text}
        {mark}
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={`New task in ${label}`}
      aria-describedby={reason ? reasonId : undefined}
      // Hover stops short of `--foreground`: at full strength the heading became
      // the brightest text in the pane, louder than the sessions it labels.
      className={cn(
        shared,
        "group/heading w-full cursor-pointer text-left transition-colors duration-150 hover:text-foreground/75",
      )}
    >
      {text}
      {mark}
      {reason}
      <Plus className="ml-auto size-3.5 shrink-0 opacity-0 transition-opacity duration-150 group-hover/heading:opacity-100" />
    </button>
  );
}

/// One hover control on a session row. Stops the click from reaching the row's
/// own handler, so acting on a session never also selects it.
function RowAction({
  label,
  active,
  onClick,
  children,
}: {
  label: string;
  active: boolean;
  onClick: (e: React.MouseEvent<HTMLButtonElement>) => void;
  children: React.ReactNode;
}) {
  return (
    // Delayed, unlike the app's default: the row is swept past on the way to
    // other rows, and a tooltip on every pass reads as noise.
    <Tooltip delayDuration={600}>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={label}
          aria-pressed={active}
          onClick={(e) => {
            e.stopPropagation();
            onClick(e);
          }}
          className={active ? "text-foreground" : "text-muted-foreground"}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  );
}

/// The fork submenu's rows, in the order they are drawn. The number key that
/// picks one is its position here — same rule `VIEW_TABS` accelerators follow —
/// so reordering moves the digits with it and there is no second table to fall
/// out of step with the labels.
const FORKS = [
  { label: "Fork in new worktree", worktree: true },
  { label: "Fork here", worktree: false },
] as const;

/// The row's right-click menu. Delete confirms in place — a second surface for
/// two words costs more than it protects, and the menu is already open under the
/// cursor. Both steps live in one `Content` so the menu holds its position
/// across the swap; reanchoring mid-decision would move the target being aimed
/// at.
///
/// `confirming` resets on open rather than on close. The content unmounts either
/// way, but the state lives out here, so without it a cancelled delete would
/// reopen already armed.
///
/// A context menu can't be opened programmatically, so `ContextMenu` takes no
/// `open` — the trigger's own `data-state` is what the row styles off, and there
/// is no second copy of the flag to fall out of step with it. The row's ⋯
/// button reaches it by dispatching a `contextmenu` event instead.
function RowMenu({
  item,
  onArchive,
  onFork,
  forkDisabled,
  onAutomate,
  aside,
  onSetAside,
  onDelete,
  onDetach,
  onMarkUnread,
  pin,
  children,
}: {
  item: SessionIndexItem;
  onArchive?: () => void;
  onFork: (worktree: boolean) => void;
  /// The session's turn is in flight. The CLI forks by reading its transcript,
  /// which a live child is appending to mid-turn, so a fork taken now can
  /// inherit half a turn. `SessionManager::fork` refuses on the same question
  /// (`turn_in_flight`, which is exactly `in_progress`) and nothing wider —
  /// a session still running a background task forks fine.
  forkDisabled: boolean;
  /// Absent where the session cannot become one, such as an Atom's chat.
  onAutomate?: () => void;
  onDelete: () => void;
  /// Absent on a row that isn't nested — there is nothing to detach from, and
  /// a disabled item on every row in the list would be noise rather than a
  /// promise of something coming.
  onDetach?: () => void;
  /// Absent where the mark would say nothing: a settled session is a history
  /// row with no Completed run to rejoin, and one already unread or mid-turn
  /// has nothing to take back.
  onMarkUnread?: () => void;
  pin?: { pinned: boolean; toggle: () => void };
  /// Whether the row reads as set aside, and so which way the item turns.
  /// Absent where the item would move nothing.
  aside?: boolean;
  onSetAside: (aside: boolean) => void;
  children: React.ReactNode;
}) {
  const [confirming, setConfirming] = useState(false);
  const menuClass = useContext(DropdownMenuClass);
  // Radix moves DOM focus onto the sub's own content only once the pointer (or
  // an arrow key) actually enters it — hovering the trigger alone opens the
  // submenu but leaves focus behind on the trigger. Reading `open` instead of
  // focus location is what lets a number fire the moment the submenu is drawn,
  // without the cursor ever crossing into it.
  const [forkOpen, setForkOpen] = useState(false);
  // A digit clicks the row rather than calling `onFork` directly, so closing the
  // menu and restoring focus stay Radix's job — picking by key and picking by
  // mouse then cannot end in different states.
  const forkRefs = useRef<(HTMLDivElement | null)[]>([]);

  return (
    <ContextMenu onOpenChange={(open) => open && setConfirming(false)}>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>

      {/* Portaled, so a click in here never reaches the row's select handler. */}
      {/* Fixed rather than fitted, so the frame doesn't resize under the cursor
          when Delete swaps the confirm step in. Set by the longest row it draws
          — 'Automate this thread', not the confirm buttons, which answer a
          question the heading above them has already asked and are one word
          each because of it. */}
      {/*
          The digit listener lives up here rather than on the sub's own content:
          `SubContent` renders through a portal, so a handler placed there only
          ever fires once focus — not just the open submenu — has moved inside
          it. React still delivers the event here through the component tree
          rather than the DOM one, so this fires the instant the submenu opens,
          whether that happened by hover or by keyboard, and no matter which of
          the two elements the key lands on.
      */}
      <ContextMenuContent
        className={cn(menuClass, "w-52 [&_[role=menuitem]]:min-h-7 [&_[role=menuitem]]:text-ui [&_svg]:size-3.5 [&_svg]:text-muted-foreground/65")}
        onKeyDown={(e) => {
          if (confirming || e.metaKey || e.altKey || e.ctrlKey || e.repeat) return;
          if (!forkOpen && (e.target as Element).closest('[role="menu"]') === e.currentTarget) {
            const key = e.key.toUpperCase();
            if (!["U", "A", "D"].includes(key)) return;
            const action = e.currentTarget.querySelector<HTMLElement>(`[aria-keyshortcuts="${key}"]`);
            if (action && !action.hasAttribute("data-disabled")) {
              e.preventDefault();
              action.click();
            }
            return;
          }
          if (!forkOpen) return;
          const picked = forkRefs.current[Number(e.key) - 1];
          if (!picked) return;
          // Holds the digit back from Radix's own typeahead, which would
          // otherwise read it as a search letter and jump focus instead.
          e.preventDefault();
          picked.click();
        }}
      >
        {confirming ? (
          <>
            {/* No title in the copy: the menu opens on the row, which stays on
                screen beside it and already names the session. */}
            <p className="px-1.5 py-1 text-ui text-muted-foreground">
              Are you sure?
            </p>

            {/* Items rather than buttons, so selecting either closes the menu on
                its own — nothing here can reopen it, and a stranded confirm step
                is the one state with no way out but Escape. */}
            <div className="mt-1 flex gap-1">
              <ContextMenuItem className="flex-1 justify-center text-ui">
                Cancel
              </ContextMenuItem>
              <ContextMenuItem
                variant="destructive"
                onSelect={onDelete}
                className="flex-1 justify-center bg-destructive/10 text-ui"
              >
                Delete
              </ContextMenuItem>
            </div>
          </>
        ) : (
          <>
            <ThreadMenuItems item={item} pin={pin && (
              <ContextMenuItem className="text-ui" onSelect={pin.toggle}>
                <Pin />
                {pin.pinned ? "Unpin" : "Pin"}
              </ContextMenuItem>
            )} />
            {/* A submenu because the two forks differ in where the copy
                *runs*, not in what it copies — both carry the whole
                conversation. Flattening them into two top-level items would put
                the rarer choice beside Delete on every row. */}
            <ContextMenuSub onOpenChange={setForkOpen}>
              <ContextMenuSubTrigger
                disabled={forkDisabled}
                className="text-ui"
              >
                <GitBranchPlus />
                Fork
              </ContextMenuSubTrigger>

              {/* Sized by its own rows. Nothing swaps in here, so there is
                  no second layout to hold a width for. */}
              <ContextMenuSubContent className={menuClass}>
                {FORKS.map((fork, i) => (
                  <ContextMenuItem
                    key={fork.label}
                    ref={(el) => {
                      forkRefs.current[i] = el;
                    }}
                    className="text-ui"
                    onSelect={() => onFork(fork.worktree)}
                  >
                    {fork.label}
                    <Kbd className="ml-auto">{i + 1}</Kbd>
                  </ContextMenuItem>
                ))}
              </ContextMenuSubContent>
            </ContextMenuSub>

            <UnavailableThreadActions />
            <ContextMenuItem disabled={!onAutomate} onSelect={onAutomate}>
              <Clock3 />
              Automate this thread
            </ContextMenuItem>

            {aside !== undefined && (
              <ContextMenuItem className="text-ui" onSelect={() => onSetAside(!aside)}>
                {aside ? <ArchiveRestore /> : <Archive />}
                {aside ? "Bring back" : "Set aside"}
              </ContextMenuItem>
            )}

            <div className="-mx-1 my-1 h-px bg-border" role="separator" />
            {onMarkUnread && (
              <ContextMenuItem aria-keyshortcuts="U" onSelect={onMarkUnread}>
                <Circle />
                Mark as unread <span className="ml-auto text-muted-foreground">U</span>
              </ContextMenuItem>
            )}

            {onDetach && (
              <ContextMenuItem className="text-ui" onSelect={onDetach}>
                <Unlink />
                Detach from parent
              </ContextMenuItem>
            )}

            <ContextMenuItem disabled={!onArchive} aria-keyshortcuts="A" onSelect={onArchive}>
              {item.archived ? <ArchiveRestore /> : <Archive />}
              {item.archived ? "Unsettle" : "Archive"} <span className="ml-auto text-muted-foreground">A</span>
            </ContextMenuItem>
            {/* `preventDefault` holds the menu open — an item select closes it by
                default, which would take the confirm step down with it. */}
            <ContextMenuItem
              variant="destructive"
              aria-keyshortcuts="D"
              onSelect={(e) => {
                e.preventDefault();
                setConfirming(true);
              }}
            >
              <Trash2 />
              Delete <span className="ml-auto text-muted-foreground">D</span>
            </ContextMenuItem>
          </>
        )}
      </ContextMenuContent>
    </ContextMenu>
  );
}

/// Connector geometry, in px from the row's left edge. `RAIL_X` sits just
/// inside the unread rail's own 8px slot, `STEP` is one level of nesting, and
/// `ELBOW` is how far the horizontal reaches before the title starts.
const RAIL_X = 12;
const STEP = 12;
const ELBOW = 10;

/// How long the pointer rests on a row before its transcript is read ahead of
/// the click. Long enough that sweeping down the list reads nothing.
const PREFETCH_HOVER_MS = 100;

/// A saved task, drawn as a session row with its created time. No mark says
/// "draft": the drafts view is the only place one is drawn. No rail and no
/// hover controls, since nothing has run. Delete sits on right-click, asking
/// first the way a session row's does, since the text is the reader's own.
function DraftRow({
  draft,
  active,
  onOpen,
  onDelete,
}: {
  draft: Draft;
  active: boolean;
  onOpen: (id: string) => void;
  onDelete: (id: string) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const menuClass = useContext(DropdownMenuClass);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (active) ref.current?.scrollIntoView({ block: "nearest" });
  }, [active]);

  return (
    <ContextMenu onOpenChange={(open) => open && setConfirming(false)}>
      <ContextMenuTrigger asChild>
      <div
        ref={ref}
        role="button"
        tabIndex={0}
        onClick={() => onOpen(draft.id)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onOpen(draft.id);
          }
        }}
        className={cn(
          "relative flex min-h-7 w-full cursor-pointer items-center rounded-md pr-0.5 pl-2 select-none",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring",
          "data-[state=open]:bg-sidebar-accent/50",
          active
            ? "bg-sidebar-accent text-sidebar-accent-foreground"
            : "text-sidebar-foreground/80 hover:bg-sidebar-accent/50",
        )}
      >
        <span className="min-w-0 flex-1 truncate text-ui">{draftTitle(draft)}</span>
        <span className="shrink-0 pl-2 text-ui text-muted-foreground">
          {relativeTime(draft.created)}
        </span>
      </div>
      </ContextMenuTrigger>
      <ContextMenuContent className={cn(menuClass, "w-40")}>
        {confirming ? (
          <>
            <p className="px-1.5 py-1 text-ui text-muted-foreground">Are you sure?</p>
            <div className="mt-1 flex gap-1">
              <ContextMenuItem className="flex-1 justify-center text-ui">Cancel</ContextMenuItem>
              <ContextMenuItem
                variant="destructive"
                onSelect={() => onDelete(draft.id)}
                className="flex-1 justify-center bg-destructive/10 text-ui"
              >
                Delete
              </ContextMenuItem>
            </div>
          </>
        ) : (
          <ContextMenuItem
            variant="destructive"
            className="text-ui"
            onSelect={(e) => {
              e.preventDefault();
              setConfirming(true);
            }}
          >
            <Trash2 />
            Delete
          </ContextMenuItem>
        )}
      </ContextMenuContent>
    </ContextMenu>
  );
}

type SessionRowProps = Parameters<typeof SessionRowImpl>[0];

/// Equal when every prop is the same value. `guides` is rebuilt by each walk of
/// the list, so it compares by its entries.
function sameRow(a: SessionRowProps, b: SessionRowProps): boolean {
  for (const key of Object.keys({ ...a, ...b }) as (keyof SessionRowProps)[]) {
    if (key === "guides") {
      if (a.guides.length !== b.guides.length || a.guides.some((g, i) => g !== b.guides[i])) return false;
    } else if (a[key] !== b[key]) return false;
  }
  return true;
}

// Every session event re-renders App, and a row is a dozen Radix parts, so an
// unchanged row has to skip its render or the list costs more than the event.
const SessionRow = memo(SessionRowImpl, sameRow);

function SessionRowImpl({
  item,
  jumpSlot,
  detailed,
  grouped,
  depth,
  guides,
  opens,
  status,
  asking,
  pr,
  active,
  faded = false,
  aside = false,
  marksLive = true,
  onSelect,
  onPrefetch,
  onDragStart,
  nested = false,
  inheritsPin = false,
  onSetFlags,
  onFork,
  onAutomate,
  onDelete,
  onDetach,
  onMarkUnread,
  project,
  server,
}: {
  item: SessionIndexItem;
  jumpSlot?: number;
  detailed: boolean;
  grouped: boolean;
  /// The project the hover card names; `null` under Other.
  project: Project | null;
  /// The remote server the row runs on, for the hover card; `null` is this Mac.
  server: string | null;
  /// Levels below the top; 0 draws no connector at all. See [`sessionRows`] —
  /// these three come out of the same walk that ordered the list.
  depth: number;
  guides: boolean[];
  opens: boolean;
  status: SessionStatus;
  asking: boolean;
  /// The pull request this row is marked with, already narrowed to one where
  /// the branch carries several. Undefined covers both "no PR" and "we couldn't
  /// ask" — the mark is decoration, so the two read the same.
  pr?: BranchMark;
  active: boolean;
  faded?: boolean;
  /// Drawn in its project's set-aside run, or flagged aside itself. Faded
  /// further than `faded`, since the reader asked for it out of the way.
  aside?: boolean;
  /// Something is still refreshing this row's mark. False in the archived view,
  /// which asks for no repos — see the call site.
  marksLive?: boolean;
  onSelect: (sessionId: string) => void;
  /// Warms the row's transcript once the pointer has rested on it, so the click
  /// finds it loaded. Loads without selecting.
  onPrefetch?: (sessionId: string) => void;
  /// Wires the row for dragging onto the transcript column. See `startSessionDrag`.
  onDragStart?: (e: React.PointerEvent<HTMLDivElement>, item: SessionIndexItem) => void;
  /// This row has a parent in the same list, so 'Detach from parent' is a real
  /// offer. Kept apart from `depth` only because a cyclic index draws a row at
  /// the top level that still has a link worth cutting.
  nested?: boolean;
  /// This row is in the Pinned group through an ancestor *and* carries no pin
  /// of its own. Pinning it would then decide nothing on screen — the row stays
  /// where it is either way — so the action is dropped rather than left
  /// offering a verb that moves nothing and leaves a flag behind. A row holding
  /// its own pin keeps the action whatever its ancestor does: that flag is the
  /// one thing there the reader can still be surprised by later.
  inheritsPin?: boolean;
  onSetFlags: (
    sessionId: string,
    flags: { archived?: boolean; pinned?: boolean; aside?: boolean },
  ) => Promise<void>;
  onFork: (sessionId: string, worktree: boolean) => Promise<void>;
  onAutomate?: (sessionId: string) => void;
  onDelete: (sessionId: string) => Promise<void>;
  onDetach: (sessionId: string) => Promise<void>;
  onMarkUnread: (sessionId: string) => void;
}) {
  // The keyboard shortcut can walk the selection past the fold, and `nearest`
  // means a row selected by click — already in view — doesn't scroll at all.
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (active) ref.current?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const hover = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(hover.current), []);
  const [hovered, setHovered] = useState(false);
  const card = useWarmHoverCard();

  // The rail this row elbows onto is its parent's, one step to the left of the
  // one it opens for its own children.
  const ownRail = RAIL_X + (depth - 1) * STEP;
  const parentCarriesOn = guides[depth - 1] ?? false;
  // The trailing slot is drawing a spinner or an orb rather than a timestamp.
  const live = (marksLive && pr?.checksState === "RUNNING") || status === "in_progress";
  // While the jump modifier is held, this row's digit takes the slot.
  const digit = useJumpDigit(item.sessionId);

  const preview = useSessionDerived(detailed && grouped ? item.sessionId : null, atomPreview);
  const previewUI = useWorkspacePreview();
  const avatar = !previewUI && item.parentSessionId && <CrewAvatar sessionId={item.sessionId} size={20}
    state={crewAvatarState({ busy: status === "in_progress", asking, unread: status === "completed" })} />;
  const activity = digit ? <Kbd>{digit}</Kbd> : status !== "in_progress" ? null :
    previewUI ? <previewUI.Activity sessionId={item.sessionId} state={asking ? "waiting" : "working"} label={asking ? "Waiting" : "Working"} /> : <Orb state="working" label="Working" size={16} />;
  const title = (
    <ScrollingTitle title={item.title} hovered={hovered} reserve={status === "in_progress" ? 22 : 44}
      className={cn("text-sm leading-5 text-clip! [mask-image:linear-gradient(to_left,transparent,black_16px)]",
        status === "in_progress"
          ? "row-reached:[mask-image:linear-gradient(to_left,transparent_12px,black_22px)]"
          : "row-reached:[mask-image:linear-gradient(to_left,transparent_30px,black_44px)]")} />
  );
  const checksRunning = marksLive && pr?.checksState === "RUNNING";
  const projectName = project?.name || basename(readablePath(item.projectPath)) || "Other";

  return (
    <HoverCard.Root open={card.open} onOpenChange={card.onOpenChange} openDelay={0} closeDelay={100}>
    <RowMenu
      item={item}
      onArchive={item.archived || status !== "in_progress" ? () => void onSetFlags(item.sessionId, { archived: !item.archived }) : undefined}
      onFork={(worktree) => void onFork(item.sessionId, worktree)}
      forkDisabled={status === "in_progress"}
      onAutomate={onAutomate && (() => onAutomate(item.sessionId))}
      onDelete={() => void onDelete(item.sessionId)}
      onDetach={nested ? () => void onDetach(item.sessionId) : undefined}
      // Never on a settled row, whose list draws no aside run.
      aside={item.archived ? undefined : aside}
      onSetAside={(v) =>
        // Setting aside unpins, or the row would stay up in Pinned.
        void onSetFlags(item.sessionId, v ? { aside: true, pinned: false } : { aside: false })
      }
      // Only a read, finished session can take the mark back: a settled one
      // has left the live list the Completed run lives in, and anything but
      // `idle` is either already unread or still working.
      //
      // `forkFrom` is the third: a fork is lazy, so its row sits at `idle`
      // holding a copied conversation the CLI has not carried out yet and no
      // turn of its own. An unread mark there would put a session that has
      // never run into the Completed run and onto the dock badge. The flag is
      // cleared by the first send, which is also the first turn there is
      // anything to read. Known ceiling: a session whose spawn failed outright
      // sits at `idle` having run nothing either, and the index says nothing
      // that tells it from one that has run and been read.
      onMarkUnread={
        status === "idle" && !item.archived && !item.forkFrom
          ? () => onMarkUnread(item.sessionId)
          : undefined
      }
      // Absent on a row that follows a pinned ancestor: it sits in Pinned
      // whichever way its own flag reads, so the verb would move nothing and
      // leave a flag behind. Absent on a settled row too, where the list draws
      // no Pinned group.
      pin={
        inheritsPin || item.archived
          ? undefined
          : {
              pinned: !!item.pinned,
              toggle: () =>
                onSetFlags(
                  item.sessionId,
                  item.aside && !item.pinned ? { pinned: true, aside: false } : { pinned: !item.pinned },
                ),
            }
      }
    >
      {/* A button can't nest a button, so the row is a div with a click handler
          and the pin/settle controls are the only real buttons inside it. */}
      {/* Hover only: Radix also opens on focus, and a click focuses the row,
          which brought the card straight back under the pointerdown closing it. */}
      <HoverCard.Trigger asChild onFocus={(e) => e.preventDefault()}>
      <div
        ref={ref}
        role="button"
        tabIndex={0}
        aria-current={active || undefined}
        onClick={() => void onSelect(item.sessionId)}
        onPointerEnter={() => {
          setHovered(true);
          clearTimeout(hover.current);
          hover.current = setTimeout(() => onPrefetch?.(item.sessionId), PREFETCH_HOVER_MS);
        }}
        onPointerLeave={(e) => {
          setHovered(false);
          clearTimeout(hover.current);
          card.onTriggerLeave(e);
        }}
        onPointerDown={(e) => {
          // A click, a drag or a right-click is the row being used, and the
          // card would sit over the menu or follow the drag.
          card.onOpenChange(false);
          onDragStart?.(e, item);
        }}
        onKeyDown={(e) => {
          // Keys bubbling up from the hover buttons are theirs: taking Enter
          // here would cancel the button's own click and select the row.
          if (e.target !== e.currentTarget) return;
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            void onSelect(item.sessionId);
          }
        }}
        className={cn(
          "group relative flex w-full shrink-0 cursor-pointer items-center rounded-md",
          detailed ? "min-h-13 py-1.5 pr-2" : "min-h-7 pr-0.5",
          // Held back rather than hidden, and brought back to full strength the
          // moment the row is reached for — the fade sorts the list at a glance
          // and must not make an old row harder to read once it's the one being
          // used.
          (faded || aside) &&
            !active &&
            "hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100",
          !active && (aside ? "opacity-30" : faded && "opacity-50"),
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring",
          // `data-state` is the trigger's, set on this element by
          // `ContextMenuTrigger asChild` — an open menu holds the row lit, since
          // the cursor is over the menu rather than the row it belongs to. In the
          // inactive branch only: the selected row's fill is already stronger.
          active
            ? "bg-sidebar-accent text-sidebar-accent-foreground"
            : "text-sidebar-foreground/80 hover:bg-sidebar-accent/50 data-[state=open]:bg-sidebar-accent/50",
        )}
      >
        {/* Two things put a mark here, and both are the reader's to clear: the
            session finished and hasn't been read, or it has stopped and is
            waiting on an answer. Working is shown on the right instead, in place
            of the timestamp — this rail is the "over to you" mark alone, so it
            keeps the left edge it can be scanned down.

            Waiting wins where both could apply, and it is the command yellow
            against the finished green: one is news that will keep, the other is
            an agent standing still until it is dealt with. `--accent-command`
            rather than a fresh amber, so the app keeps to one yellow — it
            already means "this is for you" wherever a slash command is drawn.

            The slot is always here and the rail inside it is what comes and
            goes: a mark that reflows the title would shift the text of a row
            just because its agent finished. A fixed height rather than the row's
            own, so the rail reads the same length whatever the row grows to. */}
        <span className="flex w-2 shrink-0 items-center self-stretch">
          {(asking || status === "completed") && (
            <span
              role="img"
              aria-label={asking ? "Waiting for you" : "Unread"}
              className={cn(
                "h-1.5 w-0.5 rounded-[1px]",
                asking ? "bg-accent-command" : "bg-accent-add",
              )}
            />
          )}
        </span>

        {/* The lineage, drawn as rails: this row elbows onto its parent's, and
            an ancestor's carries straight through to the last row of its
            subtree. Aria-hidden and never a target — it is a picture of the
            list's own shape, and a screen reader reads the rows in the order
            they are drawn anyway.

            Every piece sits on its own pixel and no two overlap.
            `--sidebar-border` is white at 8%, so two segments sharing a column
            stack to ~15% and read as a bright patch halfway down the rail. */}

        {/* One pass-through per ancestor above this row's own parent whose line
            is still open, each on its own column. */}
        {guides.slice(0, -1).map(
          (open, level) =>
            open && (
              <span
                key={level}
                aria-hidden
                className="pointer-events-none absolute top-0 -bottom-px w-px bg-sidebar-border"
                style={{ left: RAIL_X + level * STEP }}
              />
            ),
        )}

        {depth > 0 && (
          <>
            {/* Stops at the elbow unless the parent's rail carries on below —
                never a full-height line with the corner drawn over half of it.
                Rows sit in a `gap-px` column, so a piece that carries on has to
                reach 1px past its own bottom edge or the rail reads dashed. */}
            <span
              aria-hidden
              className="pointer-events-none absolute top-0 w-px bg-sidebar-border"
              style={{
                left: ownRail,
                height: parentCarriesOn ? "calc(100% + 1px)" : "50%",
              }}
            />
            {/* Square corner, started one pixel clear of the vertical's own
                column. */}
            <span
              aria-hidden
              className="pointer-events-none absolute h-px bg-sidebar-border"
              style={{ left: ownRail + 1, top: "50%", width: ELBOW - 5 }}
            />
          </>
        )}

        {/* The rail this row opens for the rows under it, from its own centre
            down. Without it a parent's line would start a row late. */}
        {opens && (
          <span
            aria-hidden
            className="pointer-events-none absolute -bottom-px w-px bg-sidebar-border"
            style={{ left: RAIL_X + depth * STEP, top: "50%" }}
          />
        )}

        {/* A fixed slot rather than padding, so every row at a level starts its
            title on the same column whatever else the row is carrying. */}
        {depth > 0 && (
          <span aria-hidden className="shrink-0" style={{ width: ownRail + ELBOW - 8 }} />
        )}

        {detailed ? (
          <ThreadContent
            name={projectName} project={project} preview={preview}
            machineIcon={previewUI && <previewUI.Machine sessionId={item.sessionId} display="icon" />}
            harness={item.harness} server={serverOfPath(item.cwd)} machine={server ?? serverName(LOCAL)}
            pinned={!item.archived && item.pinned}
            title={<>{avatar}{title}</>}
            status={activity ?? (previewUI ? (
              <time dateTime={item.modified} className="shrink-0 text-xs leading-4 whitespace-nowrap text-muted-foreground/75 row-reached:opacity-0">
                <RowAge iso={item.modified} />
              </time>
            ) : onDragStart && <span className="flex row-reached:opacity-0"><ThreadGrip /></span>)}
            pull={pr && <ThreadPull pr={pr} checksRunning={checksRunning} />}
          />
        ) : (
          <>
            {pr && <PrStateIcon pr={pr} className="mr-1" strokeWidth={1.5} />}
            {avatar}
            <ScrollingTitle title={item.title} hovered={hovered} reserve={live ? 64 : 40}
              className={live
                ? "row-reached:[mask-image:linear-gradient(to_left,transparent_48px,black_64px)]"
                : "row-reached:[mask-image:linear-gradient(to_left,transparent_24px,black_40px)]"} />
            {project && machinesOf(project).length > 1 && (
              <span className="ml-1 max-w-18 shrink-0 truncate text-xs text-muted-foreground row-reached:opacity-0">
                {server ?? serverName(LOCAL)}
              </span>
            )}
            <span className={cn("flex shrink-0 items-center pl-2 text-ui whitespace-nowrap text-muted-foreground",
              !live && !digit && "row-reached:opacity-0")}>
              {!digit && checksRunning
                ? <CircleDashed className="size-3.5 animate-spin text-accent-command [animation-duration:3s]" aria-label="Checks running" />
                : activity ?? <RowAge iso={item.modified} />}
            </span>
          </>
        )}

        {/* `pointer-events-none` keeps the invisible buttons unclickable. */}
        <div
          className={cn(
            "pointer-events-none absolute flex items-center opacity-0 transition-opacity duration-150 row-reached:pointer-events-auto row-reached:opacity-100",
            detailed ? "top-1" : "inset-y-0",
            activity || (!detailed && live) ? "right-6.5" : "right-1",
          )}
        >
          {/* Opens the right-click menu under the button: a synthetic
              `contextmenu` bubbles to the row's trigger, which anchors the
              menu at the event's point. One menu, two ways in. */}
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="More"
            className="order-last text-muted-foreground"
            onClick={(e) => {
              e.stopPropagation();
              const r = e.currentTarget.getBoundingClientRect();
              e.currentTarget.dispatchEvent(
                new MouseEvent("contextmenu", {
                  bubbles: true,
                  cancelable: true,
                  clientX: Math.max(4, r.right - 208),
                  clientY: (ref.current?.getBoundingClientRect().bottom ?? r.bottom) + 4,
                }),
              );
            }}
          >
            <Ellipsis />
          </Button>
          {/* No Settle while a turn is in flight: settling kills the child,
              so the turn would die mid-work with nothing saying so. Unsettle
              stays, since a settled row has no turn. */}
          {(item.archived || status !== "in_progress") && (
            <RowAction
              label={item.archived ? "Unsettle" : "Settle"}
              active={item.archived}
              onClick={(e) => {
                // Fired on the click, not after the write lands: the burst is
                // the button's own answer, and the row is gone from this list a
                // frame later. The celebration sound stays with the write in
                // `App`, where the flag is confirmed.
                if (!item.archived) burstConfetti(e.currentTarget);
                onSetFlags(item.sessionId, { archived: !item.archived });
              }}
            >
              {item.archived ? <Undo2 /> : <FolderMinus />}
            </RowAction>
          )}
        </div>
      </div>
      </HoverCard.Trigger>
    </RowMenu>
      <HoverCard.Portal>
        <HoverCard.Content
          ref={card.cardRef}
          side="right"
          align="start"
          sideOffset={8}
          collisionPadding={12}
          className={cn("z-50 data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0",
            !previewUI && "w-max max-w-96 min-w-64 rounded-xl bg-popover text-popover-foreground shadow-md ring-1 ring-foreground/10 backdrop-blur-xl")}
        >
          {previewUI ? <previewUI.SessionPreview sessionId={item.sessionId} jumpSlot={jumpSlot} />
            : <SessionCard item={item} project={project} server={server} />}
        </HoverCard.Content>
      </HoverCard.Portal>
    </HoverCard.Root>
  );
}
