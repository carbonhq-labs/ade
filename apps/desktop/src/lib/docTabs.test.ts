import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  closeDocTab, docTabs, docView, forgetDocTabs, isDocView, openDocTab, retitleDocTab, setDocFlush,
} from "./docTabs";

const storage = new Map<string, string>();
beforeEach(() => {
  storage.clear();
  forgetDocTabs();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
});
afterEach(() => vi.unstubAllGlobals());

const page = { id: "p1", server: "local", title: "Untitled", deck: false };
const deck = { id: "d1", server: "local", title: "Untitled deck", deck: true };

describe("doc tabs in a row", () => {
  it("names each document's view once", () => {
    expect(docView(page)).toBe("doc:local:p1");
    expect(isDocView("doc:local:p1")).toBe(true);
    expect(isDocView("newtab:1")).toBe(false);
  });

  it("hold a document once, per row", () => {
    openDocTab("s1", page);
    openDocTab("s1", page);
    openDocTab("s1", deck);
    expect(docTabs("s1").map((d) => d.id)).toEqual(["p1", "d1"]);
    expect(docTabs("s2")).toEqual([]);
  });

  it("survive a restart, titles included", () => {
    openDocTab("s1", page);
    retitleDocTab("s1", docView(page), "Launch notes");
    forgetDocTabs();
    expect(docTabs("s1")).toEqual([{ ...page, title: "Launch notes" }]);
  });

  it("save the editor before closing", () => {
    openDocTab("s1", page);
    const flush = vi.fn();
    setDocFlush("s1", docView(page), flush);
    closeDocTab("s1", docView(page));
    expect(flush).toHaveBeenCalledOnce();
    expect(docTabs("s1")).toEqual([]);
    forgetDocTabs();
    expect(docTabs("s1")).toEqual([]);
  });

  it("drop a stored entry this build cannot read", () => {
    storage.set("carbon.docTabs", JSON.stringify({ s1: [page, { id: 3 }], s2: "nonsense" }));
    expect(docTabs("s1")).toEqual([page]);
    expect(docTabs("s2")).toEqual([]);
  });
});
