import { organization } from "./taskOptions";
import type { Draft } from "@/hooks/useDrafts";
import { members, type SplitGroup } from "@/lib/groups";
import { projectOf } from "@/lib/projectFolders";
import type { Project, SessionIndexItem, SessionStatus } from "@/types/events";

/// One drawn row: the session, how deep it sits, and the flags its connector
/// rails are drawn from.
export type SessionListRow = {
  item: SessionIndexItem;
  /// Levels below the top. 0 is a root and draws no connector at all.
  depth: number;
  /// One entry per level *above* this row, saying whether that level's rail
  /// carries on below it. The last entry is this row's own parent — false there
  /// closes the line at the elbow, so a rail never runs on into an unrelated
  /// session.
  guides: boolean[];
  /// This row opens a rail of its own for the rows under it.
  opens: boolean;
};

/// The order the list is drawn in, with a session spawned by an agent sitting
/// directly under the one that spawned it — and the depth and guide flags each
/// row's rails are drawn from.
///
/// Order and rails come out of this one walk on purpose. Computing the rails
/// separately would let the shape drawn down the left edge disagree with the
/// order the rows are actually in, and a rail pointing at the wrong row says
/// something false about who spawned what.
///
/// A child whose parent is not in `items` is drawn at the top level rather than
/// hidden. That is the ordinary case, not an edge one: the parent may be
/// archived, filtered out by a search, or deleted outright, and a row that
/// vanished with it would be unreachable — so it draws as a root, with no rail
/// reaching for a parent that isn't there.
///
/// Depth is drawn rather than flattened: the cap allows a spawned session to
/// spawn, so a grandchild exists, and it hangs off its own parent's rail while
/// that parent still hangs off the root's.
export function sessionRows(items: SessionIndexItem[]): SessionListRow[] {
  const byRecency = (a: SessionIndexItem, b: SessionIndexItem) =>
    Date.parse(b.modified) - Date.parse(a.modified);

  const present = new Set(items.map((i) => i.sessionId));
  const parentOf = (i: SessionIndexItem) =>
    i.parentSessionId && present.has(i.parentSessionId) ? i.parentSessionId : null;

  const children = new Map<string, SessionIndexItem[]>();
  for (const item of items) {
    const parent = parentOf(item);
    if (!parent) continue;
    const group = children.get(parent);
    if (group) group.push(item);
    else children.set(parent, [item]);
  }

  // Depth-first rather than one pass over roots and their direct children: the
  // depth cap allows a spawned session to spawn, so a grandchild exists, and a
  // single pass emitted neither it nor anything below it — the row simply
  // vanished from the sidebar. Pinned by a test.
  const rows: SessionListRow[] = [];
  const seen = new Set<string>();

  const walk = (item: SessionIndexItem, depth: number, guides: boolean[]) => {
    if (seen.has(item.sessionId)) return;
    seen.add(item.sessionId);
    const row: SessionListRow = { item, depth, guides, opens: false };
    rows.push(row);

    // Filtered before the walk, not during it: the last *drawn* child is what
    // closes the rail, and a cycle can leave a listed child already emitted
    // elsewhere — counting it would run the rail on past the row it ends at.
    const kids = (children.get(item.sessionId) ?? [])
      .filter((child) => !seen.has(child.sessionId))
      .sort(byRecency);
    const before = rows.length;
    kids.forEach((child, i) => {
      walk(child, depth + 1, [...guides, i < kids.length - 1]);
    });
    row.opens = rows.length > before;
  };

  for (const root of [...items].filter((i) => !parentOf(i)).sort(byRecency)) {
    walk(root, 0, []);
  }

  // A cycle in the index reaches no root, so its rows are still unemitted here.
  // Appended rather than dropped: the sidebar losing a session is worse than
  // drawing a strange order, and `seen` is what stops the walk itself hanging.
  for (const stranded of [...items].sort(byRecency)) {
    walk(stranded, 0, []);
  }

  return rows;
}

export type ThreadGrouping = {
  groupBy: "None" | "Projects" | "Folders";
  labels: ReturnType<typeof organization>;
  folders: string[];
};

export type SessionGroup =
  | { kind: "group"; id: number; rows: SessionListRow[] }
  | { kind: "project"; project: Project; rows: SessionListRow[]; asideFrom: number }
  | { kind: "folder"; name: string; rows: SessionListRow[]; asideFrom: number }
  | { kind: "other"; rows: SessionListRow[]; asideFrom: number };

/// Three untouched days set a session aside without being asked.
const ASIDE_AFTER_MS = 3 * 24 * 60 * 60 * 1000;

/// Untouched long enough to count as set aside. Unsetting restamps
/// `modified`, which is what lets an old one come back.
// ponytail: read against the clock at render, so a row crosses the line on
// the next re-render rather than on the minute; a timer if that ever shows.
const stale = (item: SessionIndexItem) =>
  Date.now() - Date.parse(item.modified) > ASIDE_AFTER_MS;

/// The rows drawn at the bottom of their project, grayed, and everything else.
///
/// Judged per row, so a child can go on its own. A row the reader set aside
/// goes whatever its children are doing — the settle rule, where a parent
/// leaves and its children stay. A stale row stays while anything below it is
/// still moving, since that work hangs off it.
function splitAside(
  items: SessionIndexItem[],
): [aside: SessionIndexItem[], rest: SessionIndexItem[]] {
  const kids = new Map<string, SessionIndexItem[]>();
  for (const item of items) {
    if (!item.parentSessionId) continue;
    const held = kids.get(item.parentSessionId);
    if (held) held.push(item);
    else kids.set(item.parentSessionId, [item]);
  }

  // Whether anything in this subtree is fresh and not set aside. Asked past a
  // set-aside child, so a grandchild still working keeps its grandparent up.
  // Seeded false before the children are asked, so a cycle in the index
  // answers rather than recursing forever.
  const memo = new Map<string, boolean>();
  const moving = (item: SessionIndexItem): boolean => {
    const known = memo.get(item.sessionId);
    if (known !== undefined) return known;
    memo.set(item.sessionId, false);
    const v =
      (!item.aside && !stale(item)) ||
      (kids.get(item.sessionId) ?? []).some(moving);
    memo.set(item.sessionId, v);
    return v;
  };

  const aside: SessionIndexItem[] = [];
  const rest: SessionIndexItem[] = [];
  for (const item of items) (!item.aside && moving(item) ? rest : aside).push(item);
  return [aside, rest];
}

/// How many rows a project shows before "Show more", and how many more each
/// press opens.
export const PROJECT_ROWS = 5;
export const MORE_STEP = 20;

/// Whether the list is the live one. Absent in the settled list, which is a
/// history: nothing there is pinned to the top or set aside.
export type LiveSessions = {
  statusBySession: Record<string, SessionStatus>;
  asking: Set<string>;
};

/// What a closed project's row says about the chats inside it.
export type ProjectMark = "asking" | "working" | "completed";

/// The strongest mark among `rows`, or nothing. Asking wins, since an agent is
/// standing still until it is dealt with; working beats unread, since a
/// finished turn will keep.
export function projectMark(
  rows: SessionListRow[],
  statusOf: (item: SessionIndexItem) => SessionStatus,
  asking: Set<string>,
): ProjectMark | null {
  let mark: ProjectMark | null = null;
  for (const { item } of rows) {
    if (asking.has(item.sessionId)) return "asking";
    const status = statusOf(item);
    if (status === "in_progress") mark = "working";
    else if (status === "completed" && mark === null) mark = "completed";
  }
  return mark;
}

/// Pinned projects first, then the reader's own order.
export function projectOrder(projects: Project[]): Project[] {
  return [...projects.filter((p) => p.pinned), ...projects.filter((p) => !p.pinned)];
}

/// [`sessionRows`] gathered under the project each nest's root belongs to.
///
/// **Inside a project, the reader's pins lead, the rest follow newest first,
/// and set-aside rows sink to the bottom.** A nest stays whole under its root:
/// a spawned session hangs off its parent wherever its own `projectPath`
/// points, and splitting one nest across two projects would draw a child under
/// a parent that isn't there.
///
/// **Projects keep the reader's order, pinned ones first**, so rows the eye has
/// learned the position of hold still while their chats work. A session
/// matches a project through any of its folders (`projectOf`); one matching
/// none goes to a single Other run at the bottom.
///
/// `withEmpty` keeps a project holding no rows, which the live list wants —
/// every project is a way in to a new chat — and a search or the settled list
/// does not.
export function sessionGroups(
  items: SessionIndexItem[],
  projects: Project[] = [],
  live?: LiveSessions,
  splits: SplitGroup[] = [],
  withEmpty = false,
  grouping?: ThreadGrouping,
): SessionGroup[] {
  // A split group is drawn as its own run, in grid order, and its members
  // nowhere else. Rows only, no rails: a member's children stay under the
  // project, since dragging a parent into a grid did not open its children
  // there.
  const byId = new Map(items.map((i) => [i.sessionId, i]));
  const inSplit = new Set(splits.flatMap((g) => members(g)));
  const splitRuns: SessionGroup[] = splits.flatMap((g) => {
    const rows = members(g)
      .map((id) => byId.get(id))
      .filter((i): i is SessionIndexItem => Boolean(i))
      .map((item) => ({ item, depth: 0, guides: [], opens: false }));
    return rows.length ? [{ kind: "group" as const, id: g.id, rows }] : [];
  });
  const ungrouped = items.filter((i) => !inSplit.has(i.sessionId));

  // Split before the walk, so an aside child whose parent stayed is drawn as a
  // root at the bottom rather than reaching for a rail that isn't there.
  const [asideItems, activeItems] = live ? splitAside(ungrouped) : [[], ungrouped];

  // Every subtree the walk emits opens with its own root, so a depth-0 row is
  // where one nest ends and the next begins.
  const nestsOf = (list: SessionIndexItem[]) => {
    const nests: SessionListRow[][] = [];
    for (const row of sessionRows(list)) {
      if (row.depth === 0 || nests.length === 0) nests.push([]);
      nests[nests.length - 1].push(row);
    }
    return nests;
  };

  // `""` is no attached project: no project's path is ever empty.
  type Bucket = { pinned: SessionListRow[]; rest: SessionListRow[]; aside: SessionListRow[] };
  const buckets = new Map<string, Bucket>();
  const bucket = (nest: SessionListRow[]) => {
    const root = nest[0].item;
    const key = grouping?.groupBy === "None" ? ""
      : grouping?.groupBy === "Folders" ? grouping.labels[root.sessionId]?.folders[0] ?? ""
      : projectOf(projects, root.projectPath)?.path ?? "";
    let b = buckets.get(key);
    if (!b) buckets.set(key, (b = { pinned: [], rest: [], aside: [] }));
    return b;
  };
  for (const nest of nestsOf(activeItems)) {
    const b = bucket(nest);
    (live && nest[0].item.pinned ? b.pinned : b.rest).push(...nest);
  }
  for (const nest of nestsOf(asideItems)) bucket(nest).aside.push(...nest);
  // `asideFrom` is where the grayed rows start.
  const runOf = (key: string) => {
    const b = buckets.get(key) ?? { pinned: [], rest: [], aside: [] };
    return { rows: [...b.pinned, ...b.rest, ...b.aside], asideFrom: b.pinned.length + b.rest.length };
  };

  const other = runOf("");
  if (grouping?.groupBy === "None") {
    return other.rows.length ? [...splitRuns, { kind: "other", ...other }] : splitRuns;
  }
  if (grouping?.groupBy === "Folders") {
    const folders = grouping.folders.filter(name => withEmpty || buckets.has(name));
    if (other.rows.length) folders.push("");
    return [...splitRuns, ...folders.map(name => ({ kind: "folder" as const, name, ...runOf(name) }))];
  }

  const projectRuns: SessionGroup[] = projectOrder(projects).flatMap((project) => {
    const run = runOf(project.path);
    return run.rows.length || withEmpty ? [{ kind: "project" as const, project, ...run }] : [];
  });

  return [
    ...splitRuns,
    ...projectRuns,
    ...(other.rows.length ? [{ kind: "other" as const, ...other }] : []),
  ];
}

/// The order alone, for callers that only step through it.
///
/// Exported because the ⌘⇧↑/↓ shortcut walks the same sequence, and a second
/// comparator would let the two disagree about which row is "next". Rows in a
/// closed project are stepped too, and selecting one opens it.
export function sortSessions(
  items: SessionIndexItem[],
  projects: Project[] = [],
  live?: LiveSessions,
  splits: SplitGroup[] = [],
): SessionIndexItem[] {
  return sessionGroups(items, projects, live, splits).flatMap((group) =>
    group.rows.map((row) => row.item),
  );
}

/// That same order one run per step, for the chord that walks runs rather than
/// rows: a split group, a project, or Other.
export function sessionUnits(
  items: SessionIndexItem[],
  projects: Project[] = [],
  live?: LiveSessions,
  splits: SplitGroup[] = [],
  grouping?: ThreadGrouping,
): SessionIndexItem[][] {
  return sessionGroups(items, projects, live, splits, false, grouping).map((group) =>
    group.rows.map((row) => row.item),
  );
}

/// A project's drafts, drawn as one run under its name. `null` is drafts under
/// no attached project.
export type DraftRun = { project: Project | null; drafts: Draft[] };

/// Drafts gathered under their projects, newest first, in the sidebar's project
/// order, with drafts under no attached project last.
export function draftRuns(drafts: Draft[], projects: Project[] = []): DraftRun[] {
  const byPath = new Map<string, Draft[]>();
  for (const draft of [...drafts].sort((a, b) => b.created.localeCompare(a.created))) {
    const key = projectOf(projects, draft.projectPath)?.path ?? "";
    byPath.set(key, [...(byPath.get(key) ?? []), draft]);
  }
  const runs: DraftRun[] = projectOrder(projects).flatMap((project) => {
    const held = byPath.get(project.path);
    return held ? [{ project, drafts: held }] : [];
  });
  const loose = byPath.get("");
  return loose ? [...runs, { project: null, drafts: loose }] : runs;
}

/// The rows a project shows: the first `limit`, kept to whole nests so a rail
/// never runs into a row that isn't drawn, and stretched to reach `selected`
/// so the open chat is never behind "Show more".
export function shownRows(
  rows: SessionListRow[],
  limit: number,
  selected: string | null,
): SessionListRow[] {
  const at = selected ? rows.findIndex((r) => r.item.sessionId === selected) : -1;
  const want = Math.max(limit, at + 1);
  let end = 0;
  while (end < rows.length && end < want) {
    end += 1;
    while (end < rows.length && rows[end].depth > 0) end += 1;
  }
  return rows.slice(0, end);
}

/// The rows a query leaves on screen, matched on `title` alone.
///
/// Applied *before* grouping, so a project only draws where it still holds a
/// row, and before `sortSessions` flattens the result, so ⌘⇧↑/↓ steps exactly
/// the rows drawn.
///
/// Substring and case-insensitive, deliberately no more than that. Fuzzy
/// matching ranks, and a ranked list cannot stay in the recency order the rails
/// are drawn from — a child would sit under whatever scored above it rather
/// than under its parent. The titles here are one line of the reader's own
/// words, so a substring finds them.
///
/// A blank query hands the same array back, identity included, so the memo over
/// this holds while nothing is being searched for.
export function filterSessions(
  items: SessionIndexItem[],
  query: string,
): SessionIndexItem[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return items;
  const info = organization();
  return items.filter(item => {
    const labels = info[item.sessionId];
    return item.title.toLowerCase().includes(needle) || (labels &&
      [...labels.folders, ...labels.tags.map(t => "#" + t)].some(name => name.toLowerCase().includes(needle)));
  });
}

/// Whether a row has a parent to detach from, judged the same way
/// [`sessionRows`] places it — a parent that isn't on screen means the row is
/// drawn at the top level, so the menu item can never offer to cut a link the
/// list doesn't draw.
export function isNested(item: SessionIndexItem, items: SessionIndexItem[]): boolean {
  return Boolean(
    item.parentSessionId && items.some((i) => i.sessionId === item.parentSessionId),
  );
}
