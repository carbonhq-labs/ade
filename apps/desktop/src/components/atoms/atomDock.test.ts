import { describe, expect, it } from "vitest";

import {
  ATOM_TOOL_BUTTONS, ATOM_TOOLS, atomChordGates, atomDockOf, closeAtomTab, expandAtomTab, expandAtomTerminal,
  newAtomDock as fresh, reconcileAtomTerminals, rememberOpen, returnAtomTab, showAtomTab, showAtomTool,
  toggleAtomDetails, toggleAtomPane, toggleAtomTerminal, updateAtomDocks,
} from "./atomDock";

const newAtomDock = (open: boolean) => fresh("s1", open);

describe("Atom tool rail", () => {
  it("offers no repository tools and no Atom button", () => {
    expect([...ATOM_TOOLS].sort()).toEqual(["browser", "design", "docs", "more", "plan"]);
    expect(ATOM_TOOL_BUTTONS).toEqual(["terminal", "browser", "design", "docs", "more"]);
  });

  it("opens on the Atom tab by default", () => {
    expect(newAtomDock(true)).toMatchObject({ open: true, active: "atom", side: [], terminals: false, main: "chat", full: [] });
    expect(fresh("s1").open).toBe(true);
    expect(newAtomDock(false).active).toBe("atom");
  });

  it("adds a tool once, after the ones already open", () => {
    const dock = showAtomTab(showAtomTab(showAtomTab(newAtomDock(false), "browser"), "docs"), "browser");
    expect(dock).toMatchObject({ open: true, active: "browser", side: ["browser", "docs"] });
  });

  it("falls back to the next tool, the shells, then the Atom tab on close", () => {
    const tools = showAtomTab(showAtomTab(showAtomTab(newAtomDock(true), "issue"), "docs"), "plan");
    expect(closeAtomTab(showAtomTab(tools, "docs"), "docs").active).toBe("plan");
    expect(closeAtomTab(tools, "plan").active).toBe("docs");
    const shell = showAtomTab(showAtomTab(newAtomDock(true), "terminal"), "pr");
    expect(closeAtomTab(shell, "pr").active).toBe("terminal");
    expect(closeAtomTab(showAtomTab(newAtomDock(true), "pr"), "pr")).toMatchObject({ active: "atom", side: [] });
  });

  it("keeps the lit tab when another closes", () => {
    const dock = showAtomTab(showAtomTab(newAtomDock(true), "issue"), "docs");
    expect(closeAtomTab(dock, "issue")).toMatchObject({ active: "docs", side: ["docs"] });
  });

  it("hides and shows the pane where it was left", () => {
    const dock = showAtomTab(newAtomDock(true), "browser");
    const hidden = toggleAtomPane(dock);
    expect(hidden).toMatchObject({ open: false, active: "browser" });
    expect(toggleAtomPane(hidden)).toEqual(dock);
  });

  it("toggles the details from the chat header", () => {
    const onBrowser = showAtomTab(newAtomDock(true), "browser");
    expect(toggleAtomDetails(onBrowser)).toMatchObject({ open: true, active: "atom" });
    expect(toggleAtomDetails(toggleAtomDetails(onBrowser))).toMatchObject({ open: false, active: "atom" });
    expect(toggleAtomDetails(newAtomDock(false))).toMatchObject({ open: true, active: "atom" });
  });

  it("leaves the shells' tab when the last shell closes", () => {
    const dock = showAtomTab(showAtomTab(newAtomDock(true), "docs"), "terminal");
    expect(reconcileAtomTerminals(dock, [])).toMatchObject({ active: "docs", terminals: false });
    expect(reconcileAtomTerminals(dock, [{ id: "a", number: 1 }])).toBe(dock);
    const bare = showAtomTab(newAtomDock(true), "terminal");
    expect(reconcileAtomTerminals(bare, []).active).toBe("atom");
  });

  it("moves details and tools between rows without duplicating them", () => {
    let dock = expandAtomTab(newAtomDock(true), "atom");
    expect(dock).toMatchObject({ open: false, active: null, main: "atom", full: ["atom"] });
    dock = expandAtomTab(showAtomTool(dock, "docs"), "docs");
    expect(dock).toMatchObject({ main: "docs", full: ["atom", "docs"], side: [] });
    expect(showAtomTool(dock, "atom").main).toBe("atom");
    expect(returnAtomTab(dock, "docs")).toMatchObject({
      open: true, active: "docs", side: ["docs"], full: ["atom"], main: "chat",
    });
  });

  it("moves one shell at a time and leaves a closed shell out of both rows", () => {
    const shell = { id: "one", number: 1 };
    const other = { id: "two", number: 2 };
    const full = expandAtomTerminal(showAtomTab(newAtomDock(true), "terminal"), shell, true);
    expect(full).toMatchObject({ fullTerminals: [shell], terminals: true, main: "terminal:one" });
    expect(returnAtomTab(full, "terminal:one")).toMatchObject({
      open: true, active: "terminal", terminals: true, fullTerminals: [], main: "chat",
    });
    expect(reconcileAtomTerminals(full, [other])).toMatchObject({ fullTerminals: [], terminals: true, main: "chat" });
  });
});

describe("per-Atom panes", () => {
  const a = { id: "a", sessionId: "sa" };
  const b = { id: "b", sessionId: "sb" };
  const c = { id: "c", sessionId: "sc" };

  it("opens an Atom with no saved state, on its Atom tab", () => {
    expect(atomDockOf({}, a, {})).toEqual(fresh("sa"));
  });

  it("opens an untouched Atom even after another was closed", () => {
    const all = updateAtomDocks({}, a, toggleAtomPane, {});
    expect(atomDockOf(all, a, {}).open).toBe(false);
    expect(atomDockOf(all, b, rememberOpen({}, all)).open).toBe(true);
  });

  it("reopens each Atom as it was last left, after a relaunch", () => {
    const all = updateAtomDocks({}, a, toggleAtomPane, {});
    const saved = rememberOpen({}, all);
    expect(saved).toEqual({ a: false });
    expect(atomDockOf({}, a, saved).open).toBe(false);
    expect(atomDockOf({}, b, saved).open).toBe(true);
  });

  it("keeps each Atom's pane apart", () => {
    let all = updateAtomDocks({}, a, (d) => expandAtomTab(showAtomTab(d, "browser"), "browser"), {});
    all = updateAtomDocks(all, b, (d) => showAtomTab(d, "docs"), {});
    expect(atomDockOf(all, a, {})).toMatchObject({ open: false, main: "browser", full: ["browser"], side: [] });
    expect(atomDockOf(all, b, {})).toMatchObject({ open: true, active: "docs", main: "chat", full: [], side: ["docs"] });
    expect(atomDockOf(all, c, {})).toEqual(fresh("sc"));
  });

  it("drops the old chat's shells when a reset gives the Atom a new chat", () => {
    let all = updateAtomDocks({}, a, (d) => showAtomTab(showAtomTab(d, "docs"), "terminal"), {});
    expect(atomDockOf(all, a, {})).toMatchObject({ active: "terminal", terminals: true });
    const reset = { id: "a", sessionId: "sa2" };
    expect(atomDockOf(all, reset, {})).toMatchObject({ session: "sa2", open: true, active: "atom", side: ["docs"], terminals: false });
    all = updateAtomDocks(all, reset, toggleAtomPane, {});
    expect(all.a).toMatchObject({ session: "sa2", open: false, terminals: false });
  });

  it("keeps the lit tool tab and the pane's open state across a reset", () => {
    const all = updateAtomDocks({}, a, (d) => toggleAtomPane(showAtomTab(d, "browser")), {});
    expect(atomDockOf(all, { id: "a", sessionId: "sa2" }, {})).toMatchObject({ open: false, active: "browser" });
  });

  it("drops full shells on reset while retaining main tool tabs", () => {
    const all = updateAtomDocks({}, a, (d) => expandAtomTerminal(
      expandAtomTab(d, "atom"), { id: "one", number: 1 }, false,
    ), {});
    expect(atomDockOf(all, { id: "a", sessionId: "sa2" }, {})).toMatchObject({
      main: "chat", full: ["atom"], fullTerminals: [],
    });
  });

  it("returns the same record when nothing changed", () => {
    const all = updateAtomDocks({}, a, (d) => d, {});
    expect(updateAtomDocks(all, a, (d) => d, {})).toBe(all);
    const saved = rememberOpen({}, all);
    expect(rememberOpen(saved, all)).toBe(saved);
  });
});

describe("the Atom rail's shortcuts", () => {
  const gates = (dock: ReturnType<typeof newAtomDock>, rest: Partial<Parameters<typeof atomChordGates>[0]> = {}) =>
    atomChordGates({ visible: true, dock, browserPages: 0, blankTab: false, docOpen: false, ...rest });

  it("toggles the shells from anywhere on the page", () => {
    const shells = toggleAtomTerminal(newAtomDock(false));
    expect(shells).toMatchObject({ open: true, active: "terminal", terminals: true });
    expect(toggleAtomTerminal(shells)).toMatchObject({ open: false, active: "terminal" });
    expect(toggleAtomTerminal(showAtomTab(shells, "docs"))).toMatchObject({ open: true, active: "terminal" });
  });

  it("listens for the terminal chord even with the pane hidden, and for nothing under settings", () => {
    expect(gates(newAtomDock(false))).toEqual({
      terminal: true, refresh: false, closeBrowserTab: false, stepBrowser: false, saveDoc: false,
    });
    const busy = showAtomTab(newAtomDock(true), "browser");
    expect(Object.values(gates(busy, { visible: false, browserPages: 2, docOpen: true })).some(Boolean)).toBe(false);
  });

  it("closes and steps browser pages only while the browser is lit", () => {
    const browser = showAtomTab(newAtomDock(true), "browser");
    expect(gates(browser, { browserPages: 2 })).toMatchObject({ closeBrowserTab: true, stepBrowser: true, refresh: true });
    expect(gates(browser)).toMatchObject({ closeBrowserTab: false, stepBrowser: true });
    expect(gates(browser, { blankTab: true }).closeBrowserTab).toBe(true);
    expect(gates(showAtomTab(browser, "docs"), { browserPages: 2 })).toMatchObject({ closeBrowserTab: false, stepBrowser: false });
    expect(gates(toggleAtomPane(browser), { browserPages: 2 })).toMatchObject({ closeBrowserTab: false, stepBrowser: false });
  });

  it("saves a doc only while one is lit in Docs", () => {
    const docs = showAtomTab(newAtomDock(true), "docs");
    expect(gates(docs, { docOpen: true }).saveDoc).toBe(true);
    expect(gates(docs).saveDoc).toBe(false);
    expect(gates(showAtomTab(docs, "pr"), { docOpen: true }).saveDoc).toBe(false);
  });

  it("lets a full tab take the close chord before the side browser", () => {
    const dock = showAtomTab(expandAtomTab(newAtomDock(true), "docs"), "browser");
    expect(gates(dock, { blankTab: true }).closeBrowserTab).toBe(false);
    expect(gates({ ...dock, main: "chat" }, { blankTab: true }).closeBrowserTab).toBe(true);
  });
});
