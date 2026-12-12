import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe.each([
  { platform: "MacIntel", mac: true, machine: "This Mac", files: "Show in Finder", caps: ["⌘", "⇧", "C"] },
  { platform: "Linux x86_64", mac: false, machine: "This computer", files: "Show in file manager", caps: ["Ctrl", "Shift", "C"] },
  { platform: "Linux aarch64", mac: false, machine: "This computer", files: "Show in file manager", caps: ["Ctrl", "Shift", "C"] },
])("host labels on $platform", ({ platform, mac, machine, files, caps }) => {
  it("keeps shortcut hints and native labels on the host platform", async () => {
    vi.stubGlobal("navigator", { platform });
    const host = await import("./platform");
    expect(host.IS_MAC).toBe(mac);
    expect(host.LOCAL_MACHINE).toBe(machine);
    expect(host.SHOW_IN_FILES).toBe(files);
    expect(host.shortcutCaps("⌘⇧C")).toEqual(caps);
    expect(host.shortcutCaps("⌥G")).toEqual([mac ? "⌥" : "Alt", "G"]);
  });
});
