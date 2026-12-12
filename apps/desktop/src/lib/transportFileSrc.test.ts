import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: (path: string) => `asset:${path}`,
  invoke: vi.fn(),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(), emit: vi.fn() }));

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

describe("server file URLs", () => {
  it.each([
    ["Win32", "http://carbonserver.localhost/"],
    ["MacIntel", "carbonserver://localhost/"],
    ["Linux x86_64", "carbonserver://localhost/"],
  ])("uses the native webview protocol on %s", async (platform, base) => {
    vi.stubGlobal("navigator", { platform });
    vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
    const { fileSrc, qualify } = await import("./transport");
    for (const path of [String.raw`C:\Users\me\a #1%.png`, String.raw`\\nas\share\a.png`, "/home/me/a.png"]) {
      const remote = fileSrc(qualify(path, "remote"));
      expect(remote).toBe(`${base}?${new URLSearchParams({ server: "remote", path })}`);
      expect(new URL(remote).searchParams.has("token")).toBe(false);
      expect(fileSrc(path, true)).toBe(`${base}?${new URLSearchParams({ server: "local", path })}`);
      expect(fileSrc(path)).toBe(`asset:${path}`);
    }
  });

  it("keeps a Windows browser's direct server URLs", async () => {
    vi.stubGlobal("navigator", { platform: "Win32" });
    vi.stubGlobal("location", { search: "?server=ws://127.0.0.1:7317&token=browser-token" });
    const { fileSrc } = await import("./transport");
    const path = String.raw`C:\Users\me\a.png`;
    expect(fileSrc(path, true)).toBe(`http://127.0.0.1:7317/file?${new URLSearchParams({ token: "browser-token", path })}`);
  });
});
