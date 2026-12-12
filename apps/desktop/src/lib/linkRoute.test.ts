import { afterEach, describe, expect, it, vi } from "vitest";

import { expandAtomTab, newAtomDock, showAtomLink } from "@/components/atoms/atomDock";
import { boardLinkRoute, linkRoute } from "./linkRoute";
import { openLink, setLinkOpener } from "./openLink";

const atom = { id: "atom-1", sessionId: "atom-chat" };

describe("linkRoute", () => {
  it("keeps a link on an Atom's chat in that Atom, never the selected session", () => {
    expect(linkRoute(atom, "task-or-home-session")).toEqual({ to: "atom", atom });
    expect(linkRoute(atom, null)).toEqual({ to: "atom", atom });
  });

  it("opens a task tab's link in the task's own browser, as in the Tasks view", () => {
    expect(linkRoute(null, "task")).toEqual({ to: "session", sessionId: "task" });
  });

  it("falls back to the system browser with nothing to hold a tab", () => {
    expect(linkRoute(null, null)).toEqual({ to: "system" });
  });
});

// The path in the recording of #323: a plain click on a source link in an
// Atom's message ("Vercel Board docs"), which `AtomLink` hands to `openLink`.
describe("a plain click on an Atom message's link", () => {
  afterEach(() => setLinkOpener(null));

  it("reaches the app's opener to open in Carbon, not the system browser", () => {
    const opener = vi.fn();
    setLinkOpener(opener);
    openLink("https://vercel.com/docs/board", { metaKey: false, ctrlKey: false });
    expect(opener).toHaveBeenCalledWith("https://vercel.com/docs/board", { external: false });
  });

  it("goes to the system browser on ⌘-click", () => {
    const opener = vi.fn();
    setLinkOpener(opener);
    openLink("https://vercel.com/docs/board", { metaKey: true, ctrlKey: false });
    expect(opener).toHaveBeenCalledWith("https://vercel.com/docs/board", { external: true });
  });
});

describe("showAtomLink", () => {
  it("opens the sidebar Browser and leaves the chat in the row", () => {
    const dock = showAtomLink({ ...newAtomDock("atom-chat"), open: false });
    expect(dock).toMatchObject({ open: true, active: "browser", side: ["browser"], main: "chat" });
  });

  it("lights the expanded Browser in the row when Browser is expanded", () => {
    const expanded = expandAtomTab(newAtomDock("atom-chat"), "browser", false);
    expect(showAtomLink(expanded)).toMatchObject({ main: "browser", full: ["browser"], side: [] });
  });
});

describe("boardLinkRoute", () => {
  it("opens a plain click in the Board's Browser, lit", () => {
    expect(boardLinkRoute("https://github.com/a/b", false)).toEqual({ to: "board", url: "https://github.com/a/b", background: false });
  });

  it("opens ⌘-click or middle-click in a background tab of the same Browser", () => {
    expect(boardLinkRoute("https://example.com", true)).toEqual({ to: "board", url: "https://example.com/", background: true });
  });

  it("never opens a scheme other than http(s), and never the system browser", () => {
    expect(boardLinkRoute("javascript:alert(1)", false)).toEqual({ to: "none" });
    expect(boardLinkRoute("file:///etc/passwd", true)).toEqual({ to: "none" });
  });
});
