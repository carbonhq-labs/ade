import { beforeEach, describe, expect, it } from "vitest";
import { referencedThreadView } from "@/lib/board/context";

import {
  activate,
  activeView,
  ATOMS_INBOX,
  closeTab,
  coerceAtomsTabs,
  editAtomsTabs,
  follow,
  land,
  forgetAtomsTabs,
  giveBack,
  initialTabs,
  lendSelection,
  migrateAtomTabs,
  moveTab,
  navigate,
  newTabDocument,
  newTabToAtom,
  openTab,
  readAtomsTabs,
  reorderRow,
  returnsToLoan,
  sessionDestination,
  sessionTabsPlace,
  settle,
  settleLoan,
  stepTab,
  tabShowing,
  viewKey,
  viewOf,
  type AtomsClick,
  type AtomsTabsState,
  type AtomsView,
} from "./atomTabs";
import { wantsNewTab, withNewTabIntent } from "./newTabIntent";

const atom = (atomId: string): AtomsView => ({ kind: "atom", atomId });
const task = (sessionId: string, atomId?: string): AtomsView => ({ kind: "task", sessionId, ...(atomId ? { atomId } : {}) });
const threads: AtomsView = { kind: "board", route: { kind: "threads" } };
const all = () => true;
const go = (state: AtomsTabsState, ...views: AtomsView[]) => views.reduce((s, v) => navigate(s, v), state);

describe("Atoms tabs", () => {
  it("start on the Board's Inbox, with no Atom picked", () => {
    expect(activeView(initialTabs())).toEqual(ATOMS_INBOX);
  });

  it("navigate the lit tab and never open one", () => {
    const s = go(initialTabs(), atom("a"), atom("b"));
    expect(s.tabs).toHaveLength(1);
    expect(activeView(s)).toEqual(atom("b"));
  });

  it("walk Inbox → an Atom → a Board view → a task and back again in one tab", () => {
    let s = go(initialTabs(), atom("a"), threads, task("t", "a"));
    const back = (n: number) => { for (let i = 0; i < n; i++) s = stepTab(s, -1, all)!.state; };
    back(1);
    expect(activeView(s)).toEqual(threads);
    back(2);
    expect(activeView(s)).toEqual(ATOMS_INBOX);
    expect(stepTab(s, -1, all)).toBeNull();
    s = stepTab(s, 1, all)!.state;
    expect(activeView(s)).toEqual(atom("a"));
  });

  it("keep Back and Forward per tab", () => {
    let s = go(initialTabs(), atom("a"));
    s = openTab(s, ATOMS_INBOX, false, "two");
    s = go(s, atom("b"));
    expect(stepTab(s, -1, all)!.view).toEqual(ATOMS_INBOX);
    s = activate(s, s.tabs[0].id);
    expect(activeView(s)).toEqual(atom("a"));
    expect(stepTab(s, -1, all)!.view).toEqual(ATOMS_INBOX);
  });

  it("step over a view that is gone, and say so past either end", () => {
    const s = go(initialTabs(), atom("gone"), atom("b"));
    expect(stepTab(s, -1, (v) => v.kind !== "atom" || v.atomId !== "gone")!.view).toEqual(ATOMS_INBOX);
    expect(stepTab(s, 1, all)).toBeNull();
  });

  it("open new tabs beside the lit one, lit unless in the background", () => {
    const home = initialTabs();
    const first = home.tabs[0].id;
    const bg = openTab(home, atom("a"), true, "a");
    expect(bg.active).toBe(first);
    const lit = openTab(bg, ATOMS_INBOX, false, "n");
    expect(lit.tabs.map((t) => t.id)).toEqual([first, "n", "a"]);
    expect(lit.active).toBe("n");
  });

  it("find a tab already showing a task", () => {
    const s = openTab(initialTabs(), task("t"), true, "x");
    expect(tabShowing(s, task("t", "a"))?.id).toBe("x");
    expect(tabShowing(s, task("u"))).toBeNull();
  });

  it("close to the right-hand neighbour, else the left, and never the last tab", () => {
    const one = initialTabs();
    expect(closeTab(one, one.tabs[0].id)).toBe(one);
    let s = openTab(openTab(one, atom("a"), false, "a"), atom("b"), false, "b");
    s = activate(s, "a");
    expect(closeTab(s, "a").active).toBe("b");
    expect(closeTab(activate(s, "b"), "b").active).toBe("a");
  });

  it("move, and keep the same state when nothing moved", () => {
    const s = openTab(openTab(initialTabs(), atom("a"), false, "a"), atom("b"), false, "b");
    expect(moveTab(s, "b", 0).tabs.map((t) => t.id)[0]).toBe("b");
    expect(moveTab(s, "b", 2)).toBe(s);
  });

  it("place a dragged tab around the lit tab's block of views", () => {
    expect(reorderRow(["a", "b"], "lit", ["c"], "c", 0)).toEqual(["c", "a", "b", "lit"]);
    expect(reorderRow(["a", "b"], "lit", ["c"], "a", 2)).toEqual(["b", "lit", "a", "c"]);
  });

  it("settle a view without a history entry", () => {
    const s = settle(go(initialTabs(), task("t")), atom("a"));
    expect(activeView(s)).toEqual(atom("a"));
    expect(stepTab(s, -1, all)!.view).toEqual(ATOMS_INBOX);
    expect(stepTab(s, 1, all)).toBeNull();
  });
});

describe("the New tab", () => {
  const fresh = (atomId?: string): AtomsView => ({ kind: "new", ...(atomId ? { atomId } : {}) });

  it("is a tab of its own, lit, beside the one + was pressed in, recording that tab's Atom", () => {
    const s = openTab(go(initialTabs(), atom("a")), fresh("a"), false, "n");
    expect(s.active).toBe("n");
    expect(s.tabs.map((t) => viewOf(t))).toEqual([atom("a"), fresh("a")]);
  });

  it("moves on to what a card or a URL opens, and Back returns to it", () => {
    let s = go(openTab(initialTabs(), fresh("a"), false, "n"), atom("a"));
    expect(activeView(s)).toEqual(atom("a"));
    s = stepTab(s, -1, all)!.state;
    expect(activeView(s)).toEqual(fresh("a"));
    expect(stepTab(s, -1, all)).toBeNull();
  });

  it("closes into a tab already showing its Atom, since the Atom's tools are one set", () => {
    const s = newTabToAtom(openTab(go(initialTabs(), atom("a")), fresh("a"), false, "n"), "a");
    expect(s.tabs.map((t) => viewOf(t))).toEqual([atom("a")]);
    expect(s.active).toBe(s.tabs[0].id);
  });

  it("moves on in place where no other tab shows its Atom", () => {
    const s = newTabToAtom(openTab(go(initialTabs(), atom("b")), fresh("a"), false, "n"), "a");
    expect(s.tabs.map((t) => viewOf(t))).toEqual([atom("b"), atom("a")]);
    expect(s.active).toBe("n");
    expect(stepTab(s, -1, all)!.view).toEqual(fresh("a"));
  });

  it("closes unlit, leaving the lit tab lit", () => {
    let s = openTab(go(initialTabs(), atom("a")), fresh("a"), false, "n");
    s = openTab(s, threads, false, "t");
    s = newTabToAtom(s, "a", "n");
    expect(s.tabs.map((t) => t.id)).not.toContain("n");
    expect(s.active).toBe("t");
  });

  it("keeps its Atom, or none, across a restart, and drops a bad one", () => {
    const saved = { tabs: [
      { id: "x", history: { stack: [{ kind: "new", atomId: "a" }], index: 0 } },
      { id: "y", history: { stack: [{ kind: "new" }, { kind: "new", atomId: 7 }], index: 1 } },
    ], active: "y" };
    const s = coerceAtomsTabs(saved);
    expect(s.tabs.map((t) => t.history.stack)).toEqual([[fresh("a")], [fresh(), fresh()]]);
    expect(activeView(s)).toEqual(fresh());
  });
});

describe("a Board thread", () => {
  const inThread = (thread: string, kind: "inbox" | "channel" = "inbox"): AtomsView =>
    ({ kind: "board", route: kind === "channel" ? { kind, path: "general", thread } : { kind, thread } });

  it("is a place in the tab's trail, so Back closes it", () => {
    const s = go(initialTabs(), inThread("p1"), inThread("p2"));
    expect(activeView(s)).toEqual(inThread("p2"));
    expect(stepTab(s, -1, all)!.view).toEqual(inThread("p1"));
    expect(stepTab(stepTab(s, -1, all)!.state, -1, all)!.view).toEqual(ATOMS_INBOX);
  });

  it("is each tab's own: a new Inbox tab opens with none, and changing it there leaves the first", () => {
    let s = go(initialTabs(), inThread("p1"));
    const first = s.tabs[0].id;
    s = openTab(s, ATOMS_INBOX, false, "two");
    expect(activeView(s)).toEqual(ATOMS_INBOX);
    s = go(s, inThread("p2"));
    expect(activeView(activate(s, first))).toEqual(inThread("p1"));
  });

  it("opens in a tab of its own, with the one beside the list untouched", () => {
    const s = openTab(go(initialTabs(), inThread("p1")), inThread("p2", "channel"), true, "bg");
    expect(activeView(s)).toEqual(inThread("p1"));
    expect(viewOf(s.tabs[1])).toEqual(inThread("p2", "channel"));
  });

  it("survives a restart, and a Tasks route never keeps one", () => {
    const saved = { tabs: [{ id: "z", history: { stack: [inThread("p1"), inThread("p2", "channel"),
      { kind: "board", route: { kind: "tasks", thread: "p3" } }], index: 1 } }], active: "z" };
    const s = coerceAtomsTabs(saved);
    expect(s.tabs[0].history.stack).toEqual([inThread("p1"), inThread("p2", "channel"), { kind: "board", route: { kind: "tasks" } }]);
    expect(activeView(s)).toEqual(inThread("p2", "channel"));
  });
});

describe("a link resolved after its click", () => {
  // Open run looks the run up before it can go anywhere; meanwhile the reader
  // may light another tab, close this one, open Settings or leave the page.
  // The click, tab and view were taken before the lookup.
  // Two tabs, the first lit: an Atom's chat, then an Inbox tab "b".
  const twoTabs = () => { const s = openTab(go(initialTabs(), atom("a")), ATOMS_INBOX, false, "b"); return activate(s, s.tabs[0].id); };
  const clickIn = (s: AtomsTabsState, newTab = false): AtomsClick => ({ newTab, tab: s.active, at: viewKey(activeView(s)) });
  // A run's session as the routing sees it: "atom-chat" is Atom a's own
  // chat, "live" an active task of Atom a, anything else settled or gone.
  const run = (sessionId?: string) => sessionDestination(sessionId, {
    atomChat: (id) => (id === "atom-chat" ? "a" : undefined),
    active: (id) => id === "live",
    atomOf: () => "a",
  });

  it("resolves a run to an Atom's chat, a task, a settled session or Automations", () => {
    expect(run("atom-chat")).toEqual({ kind: "view", view: atom("a") });
    expect(run("live")).toEqual({ kind: "view", view: task("live", "a") });
    expect(run("settled")).toEqual({ kind: "away", to: "session", sessionId: "settled" });
    expect(run(undefined)).toEqual({ kind: "away", to: "automations" });
  });

  it("lands a task in the tab it was clicked in, leaving the lit one alone", () => {
    const start = twoTabs();
    const later = land(activate(start, "b"), run("live"), clickIn(start), true);
    if (later.kind !== "tabs") throw new Error(later.kind);
    expect(later.state.active).toBe("b");
    expect(activeView(later.state)).toEqual(ATOMS_INBOX);
    expect(viewOf(later.state.tabs[0])).toEqual(task("live", "a"));
  });

  it("opens a ⌘- or middle-clicked task behind the tab it was clicked in", () => {
    const start = twoTabs();
    const later = land(activate(start, "b"), run("live"), clickIn(start, true), true);
    if (later.kind !== "tabs") throw new Error(later.kind);
    expect(later.state.active).toBe("b");
    expect(later.state.tabs.map((t) => viewOf(t))).toEqual([atom("a"), task("live", "a"), ATOMS_INBOX]);
  });

  it("leaves the page for a settled session or Automations only while the reader is where they clicked", () => {
    const s = twoTabs();
    expect(land(s, run("settled"), clickIn(s), true)).toEqual({ kind: "away", to: "session", sessionId: "settled" });
    expect(land(s, run(undefined), clickIn(s), true)).toEqual({ kind: "away", to: "automations" });
  });

  it("never takes over the page once the reader moved on", () => {
    const s = twoTabs();
    const click = clickIn(s);
    for (const to of [run("settled"), run(undefined)]) {
      // Another tab lit, the tab moved elsewhere, the tab closed, Settings or another page up.
      expect(land(activate(s, "b"), to, click, true)).toEqual({ kind: "stale" });
      expect(land(go(s, atom("c")), to, click, true)).toEqual({ kind: "stale" });
      expect(land(closeTab(s, s.active), to, click, true)).toEqual({ kind: "stale" });
      expect(land(s, to, click, false)).toEqual({ kind: "stale" });
    }
  });

  it("refuses a ⌘- or middle-click that would leave the page, wherever the reader is", () => {
    const s = twoTabs();
    for (const to of [run("settled"), run(undefined)]) {
      expect(land(s, to, clickIn(s, true), true)).toEqual({ kind: "refused" });
      expect(land(activate(s, "b"), to, clickIn(s, true), false)).toEqual({ kind: "refused" });
    }
  });

  it("lands a mentioned Board thread in the tab it was clicked in, once its lookup answers", () => {
    // The chip was clicked in the first tab; the reader lit "b" while board_thread was out.
    const start = twoTabs();
    const thread = referencedThreadView({ channel: "dev", id: "12" });
    const later = land(activate(start, "b"), { kind: "view", view: thread }, clickIn(start), true);
    if (later.kind !== "tabs") throw new Error(later.kind);
    expect(later.state.active).toBe("b");
    expect(activeView(later.state)).toEqual(ATOMS_INBOX);
    expect(viewOf(later.state.tabs[0])).toEqual(thread);
  });

  it("drops a mentioned Board thread whose tab closed before its lookup answered", () => {
    const start = twoTabs();
    const click = clickIn(start);
    const closed = closeTab(start, start.active);
    const later = land(closed, { kind: "view", view: referencedThreadView({ channel: "dev", id: "12" }) }, click, true);
    if (later.kind !== "tabs") throw new Error(later.kind);
    expect(later.state.tabs.map((t) => viewOf(t))).toEqual(closed.tabs.map((t) => viewOf(t)));
  });

  it("goes nowhere when its tab was closed, and never opens a second tab on one task", () => {
    const s = twoTabs();
    expect(follow(s, task("t"), { newTab: false, tab: "gone", at: "" })).toBe(s);
    const shown = openTab(s, task("t"), true, "t");
    expect(follow(shown, task("t"), { newTab: true, tab: "b", at: "" })).toBe(shown);
  });
});

describe("a New tab's Page or Slides created after a delay", () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    store.clear();
    forgetAtomsTabs();
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    };
  });
  const NEW_A: AtomsView = { kind: "new", atomId: "a" };
  // Tab "b" on the Inbox, then Atom a's New tab "n", lit: the + just pressed.
  const start = () => editAtomsTabs(() => openTab(openTab(initialTabs(), ATOMS_INBOX, false, "b"), NEW_A, false, "n"));
  const clickNow = (): AtomsClick => { const s = readAtomsTabs(); return { newTab: false, tab: s.active, at: viewKey(activeView(s)) }; };
  // What App's `show` does for an Atom's document: move the asking tab on to the Atom.
  const run = async (kind: "page" | "slides", meanwhile: () => void) => {
    start();
    const click = clickNow();
    let finish!: (doc: string) => void;
    const shown: { doc: string; lit: boolean }[] = [];
    const made = newTabDocument(click, () => new Promise<string>((done) => { finish = done; }), (doc, lit) => {
      shown.push({ doc, lit });
      editAtomsTabs((s) => follow(s, atom("a"), click));
    });
    meanwhile();
    finish(`${kind}-1`);
    return { doc: await made, shown, state: readAtomsTabs() };
  };

  for (const kind of ["page", "slides"] as const) {
    it(`${kind}: moves the tab that asked on to its Atom when nothing changed`, async () => {
      const { doc, shown, state } = await run(kind, () => {});
      expect(doc).toBe(`${kind}-1`);
      expect(shown).toEqual([{ doc, lit: true }]);
      expect(state.active).toBe("n");
      expect(activeView(state)).toEqual(atom("a"));
    });

    it(`${kind}: moves only the tab that asked when another was lit meanwhile`, async () => {
      const { shown, state } = await run(kind, () => editAtomsTabs((s) => activate(s, "b")));
      expect(shown).toEqual([{ doc: `${kind}-1`, lit: false }]);
      expect(state.active).toBe("b");
      expect(activeView(state)).toEqual(ATOMS_INBOX);
      expect(viewOf(state.tabs.find((t) => t.id === "n")!)).toEqual(atom("a"));
    });

    it(`${kind}: leaves every tab alone when the asking tab moved on or closed`, async () => {
      for (const meanwhile of [
        () => editAtomsTabs((s) => navigate(s, atom("c"))),
        () => editAtomsTabs((s) => closeTab(s, "n")),
      ]) {
        const { doc, shown, state } = await run(kind, meanwhile);
        expect(doc).toBe(`${kind}-1`);
        expect(shown).toEqual([]);
        expect(state.tabs.some((t) => viewKey(viewOf(t)) === viewKey(atom("a")))).toBe(false);
      }
    });
  }
});

describe("Atoms tabs across a restart", () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    store.clear();
    forgetAtomsTabs();
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    };
  });

  it("round-trip tabs and their histories", () => {
    editAtomsTabs((s) => openTab(go(s, atom("a"), threads), task("t"), true, "t"));
    forgetAtomsTabs();
    const s = readAtomsTabs();
    expect(s.tabs.map((t) => viewOf(t))).toEqual([threads, task("t")]);
    expect(stepTab(s, -1, all)!.view).toEqual(atom("a"));
  });

  it("drop a bad tab or entry, never the row", () => {
    const s = coerceAtomsTabs({
      tabs: [
        { id: "x", history: { stack: [{ kind: "atom", atomId: "a" }, { kind: "nope" }, { kind: "board", route: { kind: "inbox" } }], index: 2 } },
        { id: "y", history: "bad" },
        null,
      ],
      active: "y",
    });
    expect(s.tabs).toHaveLength(1);
    expect(s.active).toBe("x");
    expect(viewOf(s.tabs[0])).toEqual(ATOMS_INBOX);
  });

  it("migrate the old strip: its Atom tab and task tabs, lit as it was", () => {
    const old = { tabs: [{ kind: "atom", id: "atom:a", atomId: "a" }, { kind: "task", id: "task:t", sessionId: "t", atomId: "a" }], active: "task:t" };
    const s = migrateAtomTabs(old)!;
    expect(s.tabs.map((t) => viewOf(t))).toEqual([atom("a"), task("t", "a")]);
    expect(activeView(s)).toEqual(task("t", "a"));
    expect(coerceAtomsTabs(null, old).tabs).toHaveLength(2);
    expect(activeView(coerceAtomsTabs(null, null))).toEqual(ATOMS_INBOX);
  });

  it("prefer the new format once one is saved", () => {
    const saved = { tabs: [{ id: "z", history: { stack: [threads], index: 0 } }], active: "z" };
    expect(coerceAtomsTabs(saved, { tabs: [{ kind: "atom", id: "atom:a", atomId: "a" }], active: "atom:a" }).tabs.map((t) => t.id)).toEqual(["z"]);
  });
});

describe("the new-tab intent", () => {
  it("holds for one dispatch, never past it", () => {
    expect(wantsNewTab()).toBe(false);
    let seen = false;
    withNewTabIntent(() => { seen = wantsNewTab(); });
    expect(seen).toBe(true);
    expect(wantsNewTab()).toBe(false);
  });
});

describe("the Tasks page's selection", () => {
  const tasks = { session: "s", draft: null };

  it("is lent once and remembered across task tabs", () => {
    let loan = lendSelection(null, "t1", tasks);
    expect(loan).toEqual({ from: tasks, task: "t1" });
    // The second task tab finds the selection already on a task tab.
    loan = lendSelection(loan, "t2", { session: "t1", draft: null });
    expect(loan).toEqual({ from: tasks, task: "t2" });
    expect(lendSelection(loan, "t2", { session: "t2", draft: null })).toBe(loan);
  });

  it("comes back unchanged after opening a task in an Atom tab", () => {
    const loan = lendSelection(null, "t1", tasks);
    expect(settleLoan(loan, true, "t1")).toEqual({ loan, restore: null });
    expect(settleLoan(loan, false, "t1")).toEqual({ loan: null, restore: { session: "s", draft: null } });
  });

  it("brings back a new task with its open draft", () => {
    const loan = lendSelection(null, "t1", { session: null, draft: "d1" });
    expect(settleLoan(loan, false, "t1").restore).toEqual({ session: null, draft: "d1" });
  });

  it("comes back when the borrowed task is deleted or settled", () => {
    const loan = lendSelection(null, "t1", tasks);
    // Deleting the selected task resets to a new task; that reset is not a pick.
    expect(settleLoan(loan, false, null, true)).toEqual({ loan: null, restore: tasks });
    // A plain close with the task still selected comes back as before.
    expect(settleLoan(loan, false, "t1", false).restore).toEqual(tasks);
  });

  it("still gives way to explicit navigation when the task is gone", () => {
    const loan = lendSelection(null, "t1", tasks);
    expect(settleLoan(loan, false, "x", true).restore).toBeNull();
    // ⌘N with the task still there.
    expect(settleLoan(loan, false, null, false).restore).toBeNull();
  });

  it("gives way to a way out that picked a session of its own", () => {
    const loan = lendSelection(null, "t1", tasks);
    expect(settleLoan(loan, false, "x")).toEqual({ loan: null, restore: null });
    expect(settleLoan(loan, false, null)).toEqual({ loan: null, restore: null });
    expect(settleLoan(null, false, "t1")).toEqual({ loan: null, restore: null });
  });
});

describe("the session's view tabs", () => {
  it("are the titlebar's row on the Tasks page and on a task, never on an Atom's chat or the Board", () => {
    const task = { kind: "task", sessionId: "t1" } as const;
    expect(sessionTabsPlace(false, task)).toBe("titlebar");
    expect(sessionTabsPlace(true, task)).toBe("titlebar");
    expect(sessionTabsPlace(true, atom("a"))).toBe("none");
    expect(sessionTabsPlace(true, ATOMS_INBOX)).toBe("none");
  });
});

describe("giving the selection back", () => {
  type Draft = { id: string; harness: string; model: string };
  const saved: Draft = { id: "d1", harness: "pi", model: "saved-model" };
  const drafts = new Map([[saved.id, saved]]);

  it("reopens a draft with its own controls, not the preferences", () => {
    expect(giveBack({ session: null, draft: "d1" }, (id) => drafts.get(id))).toEqual({ kind: "draft", draft: saved });
  });

  it("falls back to a new task when the draft was deleted while lent", () => {
    expect(giveBack({ session: null, draft: "gone" }, (id) => drafts.get(id))).toEqual({ kind: "new" });
    expect(giveBack({ session: null, draft: null }, (id) => drafts.get(id))).toEqual({ kind: "new" });
  });

  it("selects the session Tasks had", () => {
    expect(giveBack({ session: "s", draft: null }, () => undefined)).toEqual({ kind: "session", sessionId: "s" });
  });
});

describe("stepping back to the Tasks page during a loan", () => {
  const draftLoan = { from: { session: null, draft: "d1" }, task: "t1" };
  it("leaves a lent draft to the give-back rather than opening a new task", () => {
    expect(returnsToLoan(draftLoan, "t1", null)).toBe(true);
  });
  it("selects as usual anywhere else", () => {
    expect(returnsToLoan(null, "t1", null)).toBe(false);
    expect(returnsToLoan(draftLoan, "other", null)).toBe(false);
    expect(returnsToLoan({ from: { session: "s1", draft: null }, task: "t1" }, "t1", "s2")).toBe(false);
  });
});
