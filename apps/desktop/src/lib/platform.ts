/// The host platform controls native labels and shortcut hints.
export const IS_MAC =
  typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

export const IS_WINDOWS =
  typeof navigator !== "undefined" && /^Win/.test(navigator.platform);

/// A Windows browser can be viewing a Mac or Linux server, where fx still runs.
export const IS_WINDOWS_DESKTOP = IS_WINDOWS &&
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export const LOCAL_MACHINE = IS_MAC ? "This Mac" : IS_WINDOWS ? "This PC" : "This computer";
export const LOCAL_MACHINE_LOWER = IS_MAC ? "this Mac" : IS_WINDOWS ? "this PC" : "this computer";
export const FILE_MANAGER = IS_MAC ? "Finder" : IS_WINDOWS ? "File Explorer" : "file manager";
export const SHOW_IN_FILES = `Show in ${FILE_MANAGER}`;

const MODIFIER_CAPS: Record<string, string> = { "⌘": "Ctrl", "⌥": "Alt", "⌃": "Ctrl", "⇧": "Shift",
  ...(IS_WINDOWS ? { "⏎": "Enter", "⌫": "Backspace" } : {}),
};

/// Expand the compact Mac notation used by canvas menu hints on other hosts.
export function shortcutCaps(keys: string): string[] {
  return Array.from(keys).map((key) => IS_MAC ? key : (MODIFIER_CAPS[key] ?? key));
}
