import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

describe("Windows agent support", () => {
  it.each(["MacIntel", "Linux x86_64", "Win32"])("keeps remote fx on %s", async (platform) => {
    vi.stubGlobal("navigator", { platform });
    vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
    const { supportsAgent } = await import("./agentPlatform");
    expect(supportsAgent("fx", "remote")).toBe(true);
    expect(supportsAgent("fx", "local")).toBe(platform !== "Win32");
    for (const agent of ["claude_code", "codex", "grok", "pi", "acp:custom"] as const) {
      expect(supportsAgent(agent, "local")).toBe(true);
    }
  });

  it("keeps fx in a Windows browser viewing a server", async () => {
    vi.stubGlobal("navigator", { platform: "Win32" });
    vi.stubGlobal("window", {});
    const { supportsAgent } = await import("./agentPlatform");
    expect(supportsAgent("fx", "local")).toBe(true);
  });
});
