import { describe, expect, it } from "vitest";

import { heardOnPage } from "./useHotkey";

// The Atom page suspends the shell's chords, so the Atom rail's own — and the
// session pane's inside it, through `PageHotkeys` — must count as the page's.
describe("chords on a full-window page", () => {
  it("hears a page's own binding and the app-wide ones, nothing else", () => {
    expect(heardOnPage("terminal.toggle", true)).toBe(true);
    expect(heardOnPage("panel.tab.next", true)).toBe(true);
    expect(heardOnPage("terminal.toggle", false)).toBe(false);
    expect(heardOnPage("tab.close", false)).toBe(false);
    expect(heardOnPage("settings", false)).toBe(true);
  });
});
