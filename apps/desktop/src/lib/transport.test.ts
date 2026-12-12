import { readFileSync } from "node:fs";

import { beforeEach, describe, expect, it, vi } from "vitest";
import { IS_WINDOWS } from "./platform";

const calls: { cmd: string; args: unknown }[] = [];
vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: (p: string) => `asset://localhost/${encodeURIComponent(p)}`,
  invoke: async (cmd: string, args: unknown) => {
    calls.push({ cmd, args });
    if (cmd === "server_invoke") {
      const inner = (args as { cmd: string }).cmd;
      if (inner === "list_projects") return [{ path: "/root/app", name: "app" }];
    }
    return null;
  },
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));

const { APP_COMMANDS, displayPath, fileSrc, invoke, qualify, serverOfSession, splitPath } = await import("./transport");

beforeEach(() => {
  calls.length = 0;
});

describe("paths", () => {
  it("round-trips a remote path and leaves a local one alone", () => {
    expect(qualify("/root/app", "vps1")).toBe("carbon://vps1/root/app");
    expect(splitPath("carbon://vps1/root/app")).toEqual({ server: "vps1", path: "/root/app" });
    expect(displayPath("carbon://vps1/root/app")).toBe("/root/app");
    expect(qualify("/Users/me/app", "local")).toBe("/Users/me/app");
    expect(qualify("src/a.ts", "vps1")).toBe("src/a.ts");
  });

  it("keeps a token out of a remote file's URL", () => {
    const base = IS_WINDOWS ? "http://carbonserver.localhost/" : "carbonserver://localhost/";
    expect(fileSrc("carbon://vps1/x/a.png")).toBe(`${base}?server=vps1&path=%2Fx%2Fa.png`);
  });

  it.each([
    String.raw`C:\Users\Matthieu\My project\a#1%.png`,
    "d:/work/été/a.ts",
    String.raw`\\nas\shared files\project\a.ts`,
    String.raw`\\?\C:\very long path\a.ts`,
    String.raw`\\?\UNC\nas\share\a.ts`,
    "//nas/share/project/a.ts",
  ])("round-trips the owning Windows machine's path: %s", (path) => {
    const key = qualify(path, "windows");
    expect(key).not.toBe(path);
    expect(splitPath(key)).toEqual({ server: "windows", path });
    expect(displayPath(key)).toBe(path);
    expect(qualify(key, "another")).toBe(key);
    expect(qualify(path, "local")).toBe(path);
    const url = new URL(fileSrc(key));
    expect(url.searchParams.get("server")).toBe("windows");
    expect(url.searchParams.get("path")).toBe(path);
    expect(url.searchParams.has("token")).toBe(false);
  });

  it("keeps POSIX percent names and drive-like directories verbatim", () => {
    for (const path of ["/C:/work/a.ts", "/tmp/a%20b#1.ts", "/C%3A%5Cwork", "/%5C%5Cnas"]) {
      expect(splitPath(qualify(path, "mac"))).toEqual({ server: "mac", path });
    }
    expect(qualify("C:relative", "windows")).toBe("C:relative");
  });

  it("keeps raw relative filenames appended by file pickers", () => {
    const cwd = String.raw`C:\work\100% complete`;
    const path = `${qualify(cwd, "win")}/src/100%.ts`;
    expect(splitPath(path)).toEqual({ server: "win", path: `${cwd}/src/100%.ts` });
  });
});

describe("invoke", () => {
  it("sends a local core call to this Mac's server, and an app call to Tauri", async () => {
    await invoke("work_status", { cwd: "/Users/me/app" });
    expect(calls).toEqual([
      { cmd: "server_invoke", args: { server: "local", cmd: "work_status", args: { cwd: "/Users/me/app" } } },
    ]);
    await invoke("check_update", {});
    expect(calls[1]).toEqual({ cmd: "check_update", args: {} });
    await invoke("list_font_families");
    expect(calls[2]).toEqual({ cmd: "list_font_families", args: {} });
  });

  it("lists exactly the commands the app registers", () => {
    const lib = readFileSync(new URL("../../src-tauri/src/lib.rs", import.meta.url), "utf8");
    const block = lib.slice(lib.indexOf("generate_handler!["), lib.indexOf("])", lib.indexOf("generate_handler![")));
    const registered = [...block.matchAll(/(?:^\s*(#\[cfg\(.*\)\])\n)?^\s+(?:[a-z_]+::)*([a-z_]+),$/gm)];
    expect(new Set(registered.map(([, , name]) => name))).toEqual(APP_COMMANDS);
    // The browser UI can invoke this even in a desktop build without CEF.
    expect(registered.find(([, , name]) => name === "browser_open")?.[1]).toBeUndefined();
  });

  it("routes by a qualified argument and unwraps it", async () => {
    await invoke("send_msg", { sessionId: "s1", cwd: "carbon://vps1/root/app", attachmentPaths: [] });
    expect(calls[0]).toEqual({
      cmd: "server_invoke",
      args: { server: "vps1", cmd: "send_msg", args: { sessionId: "s1", cwd: "/root/app", attachmentPaths: [] } },
    });
    // The session learned its server, so the next call needs no path.
    expect(serverOfSession("s1")).toBe("vps1");
    await invoke("interrupt_session", { sessionId: "s1" });
    expect((calls[1].args as { server: string }).server).toBe("vps1");
  });

  it("sends native Windows paths to their server without rewriting separators", async () => {
    const cwd = String.raw`C:\Users\me\My project`;
    const attachment = String.raw`\\nas\share\picture #1.png`;
    await invoke("send_msg", {
      sessionId: "windows-session", cwd: qualify(cwd, "win"), attachmentPaths: [qualify(attachment, "win")],
    });
    expect(calls[0].args).toEqual({
      server: "win", cmd: "send_msg", args: { sessionId: "windows-session", cwd, attachmentPaths: [attachment] },
    });
    expect(serverOfSession("windows-session")).toBe("win");
  });

  it("sends pasted Carbon URLs verbatim to the terminal's session server", async () => {
    await invoke("send_msg", { sessionId: "shell", cwd: "carbon://host/project" });
    const args = { sessionId: "shell", id: "tab", data: "carbon://other/path" };
    await invoke("terminal_write", args);
    expect(calls[1].args).toEqual({ server: "host", cmd: "terminal_write", args });
    expect(serverOfSession("shell")).toBe("host");
  });

  it("keeps a Mac-side command local whatever session it names", async () => {
    await invoke("notify_session", { sessionId: "s1" });
    expect(calls[0].cmd).toBe("notify_session");
  });

  it("refuses one call naming two servers", async () => {
    await expect(invoke("x", { a: "carbon://one/a", b: "carbon://two/b" })).rejects.toThrow(/two servers/);
  });

  it("qualifies the paths a remote answer carries", async () => {
    expect(await invoke("list_projects", {}, "vps1")).toEqual([{ path: "carbon://vps1/root/app", name: "app" }]);
  });
});
