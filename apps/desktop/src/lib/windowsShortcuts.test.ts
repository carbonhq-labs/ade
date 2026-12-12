// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";

let stop: (() => void) | undefined;
afterEach(() => {
  stop?.();
  stop = undefined;
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("Windows navigation and shortcut labels", () => {
  it.each([true, false])("enables Island shortcuts only in Carbon (desktop %s)", async (desktop) => {
    vi.stubGlobal("navigator", { platform: "Win32" });
    if (desktop) vi.stubGlobal("__TAURI_INTERNALS__", {});
    const invoke = vi.fn();
    vi.doMock("./transport", () => ({ invoke }));
    try {
      const { HAS_ISLAND, ISLAND_KEYS, applyIsland } = await import("./island");
      expect(HAS_ISLAND).toBe(desktop);
      await applyIsland({ on: true, key: "option" });
      if (desktop) {
        expect(ISLAND_KEYS.map((key) => key.label)).toEqual(["Ctrl", "Alt", "Windows"]);
        expect(invoke).toHaveBeenCalledWith("configure_island", { key: "option" });
      } else {
        expect(invoke).not.toHaveBeenCalled();
      }
    } finally {
      vi.doUnmock("./transport");
    }
  });

  it("matches the Windows Island capture hotkey and rejects unmodified input", async () => {
    vi.stubGlobal("navigator", { platform: "Win32" });
    const { captureCaps, captureFrom, DEFAULT_CAPTURE, encodeCapture } = await import("./islandCapture");
    expect(encodeCapture(DEFAULT_CAPTURE)).toBe("19 4608");
    expect(captureCaps(DEFAULT_CAPTURE!)).toEqual(["Ctrl", "Shift", "2"]);
    expect(captureFrom({ code: "Digit2", ctrlKey: false, altKey: false, metaKey: false, shiftKey: true }))
      .toEqual({ refused: "Hold Ctrl, Alt or Win." });
  });

  it("uses Ctrl-click and middle-click to open tabs, and leaves Win-click alone", async () => {
    vi.stubGlobal("navigator", { platform: "Win32" });
    const { installNewTabIntent, wantsNewTab } = await import("./newTabIntent");
    const seen: boolean[] = [];
    stop = installNewTabIntent();
    const button = document.createElement("button");
    button.setAttribute("data-opens-tab", "");
    button.addEventListener("click", () => seen.push(wantsNewTab()));
    document.body.append(button);
    button.dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: true }));
    button.dispatchEvent(new MouseEvent("click", { bubbles: true, metaKey: true }));
    button.dispatchEvent(new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 }));
    expect(seen).toEqual([true, false, true]);
    expect(wantsNewTab()).toBe(false);
  });

  it("records Ctrl and labels Windows keys without treating Win as Ctrl", async () => {
    vi.stubGlobal("navigator", { platform: "Win32" });
    const { chordFromKey, formatChord } = await import("./shortcuts");
    const event = { key: "k", code: "KeyK", ctrlKey: true, metaKey: false, altKey: false, shiftKey: true };
    expect(chordFromKey(event)).toEqual({ key: "k", meta: true, alt: false, shift: true });
    expect(chordFromKey({ ...event, ctrlKey: false, metaKey: true })).toBeNull();
    expect(formatChord({ key: "Delete", meta: true, alt: false, shift: false })).toEqual(["Ctrl", "Delete"]);
    expect(formatChord({ key: "Backspace", meta: false, alt: true, shift: false })).toEqual(["Alt", "Backspace"]);
    expect(formatChord({ key: "Enter", meta: true, alt: false, shift: false })).toEqual(["Ctrl", "Enter"]);
  });
});
