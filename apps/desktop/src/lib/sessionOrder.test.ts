import { beforeAll, describe, expect, it, vi } from "vitest";

import {
  draftRuns,
  filterSessions,
  isNested,
  projectMark,
  sessionGroups,
  sessionRows,
  sessionUnits,
  shownRows,
  sortSessions,
} from "@/lib/sessionGroups";
import type { LiveSessions } from "@/lib/sessionGroups";
import type { Draft } from "@/hooks/useDrafts";
import type { Project, SessionIndexItem, SessionStatus } from "@/types/events";

/// Only the fields the ordering reads. Everything else on the index item is
/// irrelevant here and spelling it out would make each case harder to read than
/// the rule it pins.
function item(
  sessionId: string,
  modified: string,
  parentSessionId: string | null = null,
  projectPath = "/repo",
  pinned = false,
): SessionIndexItem {
  return {
    sessionId,
    branch: sessionId,
    modified,
    parentSessionId,
    projectPath,
    pinned,
  } as unknown as SessionIndexItem;
}

/// The same row, pinned. A separate spelling rather than a fifth positional
/// argument at every call, since the project path in front of it is rarely the
/// thing the pinned cases are about.
const pin = (
  sessionId: string,
  modified: string,
  parentSessionId: string | null = null,
  projectPath = "/repo",
) => item(sessionId, modified, parentSessionId, projectPath, true);

const ids = (items: SessionIndexItem[]) => items.map((i) => i.sessionId);

/// Only the fields the grouping reads: the folders a session is matched
/// through, and the pin that orders projects.
const project = (path: string, folders: string[] = [], pinned = false) =>
  ({ path, folders, pinned }) as unknown as Project;

/// A live reading, which is what turns on pins and aside.
const live = (
  statusBySession: Record<string, SessionStatus> = {},
  asking: string[] = [],
): LiveSessions => ({ statusBySession, asking: new Set(asking) });

/// What names each run — a project's primary path, a split group, or Other.
const label = (group: ReturnType<typeof sessionGroups>[number]) =>
  group.kind === "group"
    ? `Group ${group.id}`
    : group.kind === "project"
      ? group.project.path
      : "Other";

/// Each run as its heading and the rows drawn under it.
const shape = (groups: ReturnType<typeof sessionGroups>) =>
  groups.map((g) => [label(g), g.rows.map((r) => r.item.sessionId)] as const);

// Ahead of every fixture date, so three idle days never set a row aside here.
// The cases that are about that move the clock themselves.
beforeAll(() => {
  vi.useFakeTimers({ now: new Date("2026-01-01T00:00:00Z"), toFake: ["Date"] });
});

describe("sortSessions", () => {
  it("orders top-level sessions newest first", () => {
    const items = [
      item("old", "2026-01-01T00:00:00Z"),
      item("new", "2026-03-01T00:00:00Z"),
      item("mid", "2026-02-01T00:00:00Z"),
    ];

    expect(ids(sortSessions(items))).toEqual(["new", "mid", "old"]);
  });

  it("puts a spawned session directly under the one that spawned it", () => {
    // The child is the oldest row in the list, so recency alone would sort it
    // last — being under its parent is what this asserts.
    const items = [
      item("parent", "2026-02-01T00:00:00Z"),
      item("other", "2026-03-01T00:00:00Z"),
      item("child", "2026-01-01T00:00:00Z", "parent"),
    ];

    expect(ids(sortSessions(items))).toEqual(["other", "parent", "child"]);
  });

  it("orders siblings among themselves by recency", () => {
    const items = [
      item("parent", "2026-01-01T00:00:00Z"),
      item("younger", "2026-02-01T00:00:00Z", "parent"),
      item("older", "2026-01-15T00:00:00Z", "parent"),
    ];

    expect(ids(sortSessions(items))).toEqual(["parent", "younger", "older"]);
  });

  it("keeps a child whose parent is not on screen", () => {
    // The ordinary case, not an edge one: the parent may be archived, filtered
    // to another project, or deleted. A row that vanished with it would be
    // unreachable.
    const items = [
      item("orphan", "2026-01-01T00:00:00Z", "gone"),
      item("plain", "2026-02-01T00:00:00Z"),
    ];

    expect(ids(sortSessions(items))).toEqual(["plain", "orphan"]);
  });

  it("nests a grandchild under its own parent, not the root", () => {
    const items = [
      item("root", "2026-03-01T00:00:00Z"),
      item("child", "2026-02-01T00:00:00Z", "root"),
      item("grandchild", "2026-01-01T00:00:00Z", "child"),
    ];

    expect(ids(sortSessions(items))).toEqual(["root", "child", "grandchild"]);
  });

  it("returns every session exactly once", () => {
    // The flatMap builds the list from two collections, so a row belonging to
    // neither — or to both — is the failure worth pinning.
    const items = [
      item("a", "2026-03-01T00:00:00Z"),
      item("b", "2026-02-01T00:00:00Z", "a"),
      item("c", "2026-01-01T00:00:00Z", "missing"),
      item("d", "2026-04-01T00:00:00Z"),
    ];

    expect(ids(sortSessions(items)).sort()).toEqual(["a", "b", "c", "d"]);
  });

  it("still draws every row when the index holds a cycle", () => {
    // Nothing should be able to write one, but the walk recurses — so a cycle
    // that did exist would hang the sidebar rather than mis-sort it. Both rows
    // reach no root, so this also pins that they are appended, not dropped.
    const items = [
      item("a", "2026-01-01T00:00:00Z", "b"),
      item("b", "2026-02-01T00:00:00Z", "a"),
      item("free", "2026-03-01T00:00:00Z"),
    ];

    expect(ids(sortSessions(items)).sort()).toEqual(["a", "b", "free"]);
  });

  it("steps the pinned rows first, matching the order drawn", () => {
    // ⌘⇧↑/↓ walks this, so a pin that led the sidebar but sorted last here
    // would make the shortcut step an order nothing on screen shows.
    const items = [
      item("newest", "2026-04-01T00:00:00Z"),
      pin("pinned", "2026-01-01T00:00:00Z"),
      item("mid", "2026-02-01T00:00:00Z"),
    ];

    expect(ids(sortSessions(items, [], live()))).toEqual(["pinned", "newest", "mid"]);
  });

  it("returns every session exactly once with pins in the list", () => {
    // Three collections build the list now, so a row belonging to none — or to
    // two of them — is still the failure worth pinning.
    const items = [
      pin("a", "2026-03-01T00:00:00Z"),
      item("b", "2026-02-01T00:00:00Z", "a"),
      pin("c", "2026-01-01T00:00:00Z", "b"),
      item("d", "2026-04-01T00:00:00Z"),
    ];

    expect(ids(sortSessions(items)).sort()).toEqual(["a", "b", "c", "d"]);
  });

  it("does not mutate the array it was given", () => {
    const items = [
      item("a", "2026-01-01T00:00:00Z"),
      item("b", "2026-02-01T00:00:00Z"),
    ];
    sortSessions(items);

    expect(ids(items)).toEqual(["a", "b"]);
  });
});

describe("sessionRows", () => {
  /// The layout of one row, in the shape the assertions read most plainly.
  const layout = (rows: ReturnType<typeof sessionRows>) =>
    rows.map((r) => [r.item.sessionId, r.depth, r.guides, r.opens] as const);

  it("draws a grandchild one step further in than its parent", () => {
    // Depth is drawn rather than flattened, so the chain reads as a tree and
    // not as one rail with everything below the root hanging off it.
    const rows = sessionRows([
      item("root", "2026-03-01T00:00:00Z"),
      item("child", "2026-02-01T00:00:00Z", "root"),
      item("grandchild", "2026-01-01T00:00:00Z", "child"),
    ]);

    expect(layout(rows)).toEqual([
      ["root", 0, [], true],
      ["child", 1, [false], true],
      ["grandchild", 2, [false, false], false],
    ]);
  });

  it("keeps an ancestor's rail open past its later descendants", () => {
    // `younger`'s subtree is drawn between `younger` and `older`, so the root's
    // rail has to pass straight through those rows — and close on the last row
    // of the subtree it belongs to, which is `older` itself.
    const rows = sessionRows([
      item("root", "2026-04-01T00:00:00Z"),
      item("younger", "2026-03-01T00:00:00Z", "root"),
      item("older", "2026-01-01T00:00:00Z", "root"),
      item("leaf", "2026-02-01T00:00:00Z", "younger"),
    ]);

    expect(layout(rows)).toEqual([
      ["root", 0, [], true],
      // The root's rail carries on: `older` is still to come.
      ["younger", 1, [true], true],
      // Sits under an open root rail *and* an open `younger` rail.
      ["leaf", 2, [true, false], false],
      // Last of the root's children, so the line ends at this elbow.
      ["older", 1, [false], false],
    ]);
  });

  it("draws a child whose parent is not on screen at the top level", () => {
    // The parent may be archived, filtered to another project, or deleted, so
    // the row draws as a root — a rail reaching for it would point at nothing.
    const rows = sessionRows([
      item("orphan", "2026-01-01T00:00:00Z", "gone"),
      item("plain", "2026-02-01T00:00:00Z"),
    ]);

    expect(layout(rows)).toEqual([
      ["plain", 0, [], false],
      ["orphan", 0, [], false],
    ]);
  });

  it("opens no rail on a row with nothing drawn under it", () => {
    // `opens` is read off what was emitted, not off what the index claims: a
    // cycle can list a child that was already drawn elsewhere, and a rail
    // opened for it would hang below the last row with nothing to reach.
    const rows = sessionRows([
      item("a", "2026-01-01T00:00:00Z", "b"),
      item("b", "2026-02-01T00:00:00Z", "a"),
    ]);

    expect(rows.at(-1)?.opens).toBe(false);
  });
});

describe("isNested", () => {
  it("is true only when the parent is in the same list", () => {
    const parent = item("parent", "2026-02-01T00:00:00Z");
    const child = item("child", "2026-01-01T00:00:00Z", "parent");
    const orphan = item("orphan", "2026-01-01T00:00:00Z", "gone");

    // Judged the same way `sortSessions` places the row, so the marker can
    // never point at a parent that isn't drawn.
    expect(isNested(child, [parent, child, orphan])).toBe(true);
    expect(isNested(orphan, [parent, child, orphan])).toBe(false);
    expect(isNested(parent, [parent, child, orphan])).toBe(false);
  });
});


describe("sessionGroups", () => {
  it("gathers each project's chats under it, in the project list's order", () => {
    const items = [
      item("b1", "2026-01-04T00:00:00Z", null, "/b"),
      item("a1", "2026-01-03T00:00:00Z", null, "/a"),
      item("a2", "2026-01-05T00:00:00Z", null, "/a"),
    ];

    expect(shape(sessionGroups(items, [project("/a"), project("/b")], live()))).toEqual([
      ["/a", ["a2", "a1"]],
      ["/b", ["b1"]],
    ]);
  });

  it("puts pinned projects first, keeping the order among the rest", () => {
    const items = [
      item("a", "2026-01-01T00:00:00Z", null, "/a"),
      item("b", "2026-01-01T00:00:00Z", null, "/b"),
      item("c", "2026-01-01T00:00:00Z", null, "/c"),
    ];
    const projects = [project("/a"), project("/b"), project("/c", [], true)];

    expect(sessionGroups(items, projects, live()).map(label)).toEqual(["/c", "/a", "/b"]);
  });

  it("lists a chat under its project through any folder, worktrees included", () => {
    const items = [
      item("extra", "2026-01-03T00:00:00Z", null, "/x/t3code"),
      item("tree", "2026-01-02T00:00:00Z", null, "/x/carbon/.claude/worktrees/w"),
      item("main", "2026-01-01T00:00:00Z", null, "/x/carbon"),
      item("sibling", "2026-01-04T00:00:00Z", null, "/x/carbon2"),
    ];
    const projects = [project("/x/carbon", ["/x/t3code"])];

    expect(shape(sessionGroups(items, projects, live()))).toEqual([
      ["/x/carbon", ["extra", "tree", "main"]],
      ["Other", ["sibling"]],
    ]);
  });

  it("sends every chat under no attached project to one Other run at the bottom", () => {
    const items = [
      item("lost1", "2026-01-03T00:00:00Z", null, "/gone1"),
      item("kept", "2026-01-02T00:00:00Z", null, "/a"),
      item("lost2", "2026-01-01T00:00:00Z", null, "/gone2"),
    ];

    expect(shape(sessionGroups(items, [project("/a")], live()))).toEqual([
      ["/a", ["kept"]],
      ["Other", ["lost1", "lost2"]],
    ]);
  });

  it("leads with pins and sinks set-aside rows inside a project", () => {
    const items = [
      item("newest", "2026-01-05T00:00:00Z"),
      pin("pinned", "2026-01-01T00:00:00Z"),
      { ...item("aside", "2026-01-06T00:00:00Z"), aside: true } as SessionIndexItem,
      item("older", "2026-01-02T00:00:00Z"),
    ];
    const [group] = sessionGroups(items, [project("/repo")], live());

    expect(shape([group])).toEqual([["/repo", ["pinned", "newest", "older", "aside"]]]);
    expect(group.kind !== "group" && group.asideFrom).toBe(3);
  });

  it("sets a row aside after three untouched days, unless its child still moves", () => {
    vi.setSystemTime(new Date("2026-02-01T00:00:00Z"));
    const items = [
      item("fresh", "2026-01-31T00:00:00Z"),
      item("stale", "2026-01-01T00:00:00Z"),
      item("parent", "2026-01-01T00:00:00Z"),
      item("child", "2026-01-31T12:00:00Z", "parent"),
    ];

    expect(shape(sessionGroups(items, [project("/repo")], live()))).toEqual([
      ["/repo", ["fresh", "parent", "child", "stale"]],
    ]);
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
  });

  it("neither leads with pins nor sets anything aside in the settled list", () => {
    const items = [
      item("newer", "2026-01-02T00:00:00Z"),
      { ...pin("pinned", "2026-01-01T00:00:00Z"), aside: true } as SessionIndexItem,
    ];

    expect(shape(sessionGroups(items, [project("/repo")]))).toEqual([
      ["/repo", ["newer", "pinned"]],
    ]);
  });

  it("keeps a spawned session under its parent's project", () => {
    // A nest is filed by its root, so the child is never drawn under a parent
    // sitting in another project.
    const items = [
      item("parent", "2026-01-02T00:00:00Z", null, "/a"),
      item("child", "2026-01-01T00:00:00Z", "parent", "/b"),
    ];

    expect(shape(sessionGroups(items, [project("/a"), project("/b")], live()))).toEqual([
      ["/a", ["parent", "child"]],
    ]);
  });

  it("draws a project with no chats only when asked to", () => {
    const projects = [project("/a"), project("/b")];
    const items = [item("a1", "2026-01-01T00:00:00Z", null, "/a")];

    expect(sessionGroups(items, projects, live()).map(label)).toEqual(["/a"]);
    expect(sessionGroups(items, projects, live(), [], true).map(label)).toEqual(["/a", "/b"]);
  });

  it("steps the same order it draws", () => {
    const items = [
      item("b1", "2026-01-04T00:00:00Z", null, "/b"),
      pin("a-pin", "2026-01-01T00:00:00Z", null, "/a"),
      item("a1", "2026-01-03T00:00:00Z", null, "/a"),
      item("lost", "2026-01-05T00:00:00Z", null, "/gone"),
    ];
    const projects = [project("/a"), project("/b")];

    expect(ids(sortSessions(items, projects, live()))).toEqual(["a-pin", "a1", "b1", "lost"]);
    expect(sessionUnits(items, projects, live()).map(ids)).toEqual([
      ["a-pin", "a1"],
      ["b1"],
      ["lost"],
    ]);
  });
});

describe("projectMark", () => {
  const rows = (...sessions: SessionIndexItem[]) => sessionRows(sessions);
  const statusOf = (statuses: Record<string, SessionStatus>) => (i: SessionIndexItem) =>
    statuses[i.sessionId] ?? "idle";

  it("says the strongest thing any chat inside holds", () => {
    const all = rows(item("a", "2026-01-03"), item("b", "2026-01-02"), item("c", "2026-01-01"));

    expect(projectMark(all, statusOf({}), new Set())).toBe(null);
    expect(projectMark(all, statusOf({ a: "completed" }), new Set())).toBe("completed");
    expect(projectMark(all, statusOf({ a: "completed", b: "in_progress" }), new Set())).toBe("working");
    expect(projectMark(all, statusOf({ a: "completed", b: "in_progress" }), new Set(["c"]))).toBe("asking");
  });
});

describe("shownRows", () => {
  const list = sessionRows([
    item("r1", "2026-01-09T00:00:00Z"),
    item("r1-kid", "2026-01-01T00:00:00Z", "r1"),
    item("r2", "2026-01-08T00:00:00Z"),
    item("r3", "2026-01-07T00:00:00Z"),
    item("r4", "2026-01-06T00:00:00Z"),
  ]);

  it("stops at the limit, finishing the nest it is in", () => {
    expect(shownRows(list, 1, null).map((r) => r.item.sessionId)).toEqual(["r1", "r1-kid"]);
    expect(shownRows(list, 3, null).map((r) => r.item.sessionId)).toEqual(["r1", "r1-kid", "r2"]);
  });

  it("reaches the selected chat past the limit", () => {
    expect(shownRows(list, 1, "r4").map((r) => r.item.sessionId)).toEqual(["r1", "r1-kid", "r2", "r3", "r4"]);
  });
});

describe("filterSessions", () => {
  /// The one field the search reads, on top of what the rows around it need to
  /// sit in a nest and under a project.
  const titled = (
    sessionId: string,
    title: string,
    parentSessionId: string | null = null,
    projectPath = "/repo",
  ): SessionIndexItem =>
    ({
      ...item(sessionId, "2026-01-01T00:00:00Z", parentSessionId, projectPath),
      title,
    }) as SessionIndexItem;

  it("matches a substring of the title, whatever the case", () => {
    const items = [
      titled("a", "Fix the parser"),
      titled("b", "PARSER rewrite"),
      titled("c", "Sidebar search"),
    ];

    expect(ids(filterSessions(items, "parser"))).toEqual(["a", "b"]);
    expect(ids(filterSessions(items, "PaRsEr"))).toEqual(["a", "b"]);
    expect(ids(filterSessions(items, "search"))).toEqual(["c"]);
  });

  it("hands a blank query the same array back", () => {
    // Identity, not just contents: the memo over this holds while nothing is
    // being searched for, so the rows below keep the objects they were drawn
    // from.
    const items = [titled("a", "Fix the parser")];

    expect(filterSessions(items, "")).toBe(items);
    expect(filterSessions(items, "   ")).toBe(items);
  });

  it("ignores the whitespace around a query", () => {
    const items = [titled("a", "Fix the parser")];

    expect(ids(filterSessions(items, "  parser "))).toEqual(["a"]);
  });

  it("comes back empty when nothing matches", () => {
    expect(filterSessions([titled("a", "Fix the parser")], "codex")).toEqual([]);
  });

  it("draws a child at the top level once its parent is filtered out", () => {
    const items = [
      titled("parent", "Something else"),
      titled("child", "Fix the parser", "parent"),
    ];
    const found = filterSessions(items, "parser");

    expect(isNested(found[0], found)).toBe(false);
    expect(sessionRows(found).map((r) => r.depth)).toEqual([0]);
  });

  it("leaves a project with nothing matching undrawn", () => {
    const items = [
      titled("a1", "Fix the parser", null, "/a"),
      titled("b1", "Sidebar search", null, "/b"),
    ];
    const groups = sessionGroups(filterSessions(items, "parser"), [project("/a"), project("/b")], live());

    expect(groups.map(label)).toEqual(["/a"]);
  });
});

describe("split groups", () => {
  it("draws a group as its own run first, in grid order, with its members nowhere else", () => {
    const items = [
      pin("pinned-member", "2026-01-03T00:00:00Z"),
      item("newer", "2026-01-02T00:00:00Z", null, "/other"),
      item("older", "2026-01-01T00:00:00Z"),
      item("child", "2026-01-04T00:00:00Z", "older"),
    ];
    const splits = [{ id: 2, columns: [["older"], ["pinned-member"]], space: null }];
    const projects = [project("/repo"), project("/other")];

    // The child of a member stays under the project, since dragging a parent
    // into the grid did not open it there.
    expect(shape(sessionGroups(items, projects, live(), splits))).toEqual([
      ["Group 2", ["older", "pinned-member"]],
      ["/repo", ["child"]],
      ["/other", ["newer"]],
    ]);
    expect(ids(sortSessions(items, projects, live(), splits))).toEqual([
      "older",
      "pinned-member",
      "child",
      "newer",
    ]);
  });

  it("skips a member the list no longer holds and a group left with none", () => {
    const items = [item("a", "2026-01-01T00:00:00Z")];
    const splits = [
      { id: 1, columns: [["gone"], ["a"]], space: null },
      { id: 2, columns: [["x"], ["y"]], space: null },
    ];
    expect(shape(sessionGroups(items, [], live(), splits))).toEqual([["Group 1", ["a"]]]);
  });
});

describe("draftRuns", () => {
  const draft = (id: string, projectPath: string, created = "2026-10-01T00:00:00Z") =>
    ({ id, projectPath, created }) as unknown as Draft;
  const runs = (drafts: Draft[], projects: Project[]) =>
    draftRuns(drafts, projects).map((r) => `${r.project?.path ?? "Other"}: ${r.drafts.map((d) => d.id)}`);

  it("gathers drafts under their projects, newest first, Other last", () => {
    expect(
      runs(
        [
          draft("old", "/a", "2026-09-01"),
          draft("x", "/gone"),
          draft("new", "/a", "2026-09-02"),
          draft("b", "/b/.claude/worktrees/w"),
        ],
        [project("/b"), project("/a")],
      ),
    ).toEqual(["/b: b", "/a: new,old", "Other: x"]);
  });
});

describe("thread grouping", () => {
  const projects = [project("/repo"), project("/site")];
  const items = [
    item("older", "2026-02-02", null, "/repo"),
    item("newer", "2026-02-03", null, "/site"),
    item("child", "2026-02-04", "older"),
    pin("first", "2026-02-01"),
  ];
  const labels = { newer: { folders: ["Review"], tags: [] }, older: { folders: ["Review"], tags: [] } };

  it("orders threads across projects and keeps children with their parent", () => {
    const groups = sessionGroups(items, projects, live(), [], true, { groupBy: "None", folders: [], labels });
    expect(shape(groups)).toEqual([["Other", ["first", "newer", "older", "child"]]]);
  });

  it("keeps empty folders visible until filtered and collects unfiled threads once", () => {
    const grouping = { groupBy: "Folders" as const, folders: ["Later", "Review"], labels };
    const groups = sessionGroups(items, projects, live(), [], true, grouping);
    expect(groups.map(g => g.kind === "folder" && g.name)).toEqual(["Later", "Review", ""]);
    expect(groups.map(g => g.rows.map(row => row.item.sessionId))).toEqual([[], ["newer", "older", "child"], ["first"]]);
    expect(sessionGroups(items, projects, live(), [], false, grouping)).toHaveLength(2);
  });
});
