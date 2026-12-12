// @vitest-environment happy-dom
import { act, useCallback, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { acknowledgeFocus, type SettingsFocus } from "@/lib/board/context";
import McpSettings from "./McpSettings";
import SkillsSettings from "./SkillsSettings";

// A Board chip asks Settings to show one skill or MCP server. These mount the real panes
// under a parent that holds and acknowledges the request the way App does.

const fixtures = vi.hoisted(() => ({
  listing: null as unknown,
  sources: null as unknown,
  read: vi.fn(async () => ({ name: "Example", description: "Fixture", body: "" })),
}));
vi.mock("@/hooks/useSkills", () => ({
  useSkills: () => ({ listing: fixtures.listing, busy: false }),
  readSkill: fixtures.read,
}));
vi.mock("@/hooks/useMcpServers", () => ({
  useMcpServers: () => ({ sources: fixtures.sources, status: null, busy: false, checking: false, error: null }),
}));
vi.mock("@/hooks/useMcpLogin", () => ({
  useMcpLogin: () => ({ states: {}, signIn: vi.fn() }),
  mcpSignedIn: () => false,
}));

const SKILL = "/fixture/skills/example";
const skills = (...paths: string[]) => ({
  roots: [{
    id: "fixture", path: "/fixture/skills", writable: true, readers: [],
    skills: paths.map((path) => ({ name: path.split("/").at(-1), path, description: "Fixture", locked: null })),
  }],
  targets: [],
});
const server = (name: string) => ({ name, transport: "stdio", command: "npx", args: [], env: [], url: null, headers: [], enabled: true, inherited: false });
const source = (id: string, ...names: string[]) => ({
  id, file: null, owner: "claude_code", readers: ["claude_code"], project: null, path: "", label: id, servers: names.map(server), error: null,
});

let node: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let ask: (focus: SettingsFocus | null) => void = () => {};
let held: () => SettingsFocus | null = () => null;

function Parent({ pane, shown, first }: { pane: "skills" | "mcp"; shown: boolean; first: SettingsFocus }) {
  const [focus, setFocus] = useState<SettingsFocus | null>(first);
  ask = setFocus;
  held = () => focus;
  const done = useCallback((n: number) => setFocus((current) => acknowledgeFocus(current, n)), []);
  if (!shown) return null;
  return pane === "skills"
    ? <SkillsSettings focus={focus ?? undefined} onFocused={done} />
    : <McpSettings projects={[]} focus={focus ?? undefined} onFocused={done} />;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  node = document.createElement("div");
  document.body.append(node);
  root = createRoot(node);
  fixtures.read.mockClear();
});
afterEach(() => {
  act(() => root.unmount());
  node.remove();
  vi.unstubAllGlobals();
});

const show = (pane: "skills" | "mcp", shown: boolean, first: SettingsFocus) => act(async () => root.render(
  <TooltipProvider><Parent pane={pane} shown={shown} first={first} /></TooltipProvider>,
));
const litRows = () => [...node.querySelectorAll("[data-mcp-row]")].filter((row) => row.className.includes("bg-accent")).map((row) => row.getAttribute("data-mcp-row"));

describe("a skill chip", () => {
  const focus: SettingsFocus = { tab: "skills", key: SKILL, n: 1 };

  it("opens its skill once a fresh list replaces a cached one without it", async () => {
    fixtures.listing = skills();
    await show("skills", true, focus);
    expect(fixtures.read).not.toHaveBeenCalled();
    expect(held()).toEqual(focus);
    fixtures.listing = skills(SKILL);
    await show("skills", true, focus);
    expect(fixtures.read).toHaveBeenCalledOnce();
    expect(held()).toBeNull();
  });

  it("does not open the skill again on an ordinary return to the tab", async () => {
    fixtures.listing = skills(SKILL);
    await show("skills", true, focus);
    expect(fixtures.read).toHaveBeenCalledOnce();
    await show("skills", false, focus);
    await show("skills", true, focus);
    expect(fixtures.read).toHaveBeenCalledOnce();
  });

  it("opens a second chip clicked after the first was shown", async () => {
    fixtures.listing = skills(SKILL, "/fixture/skills/other");
    await show("skills", true, focus);
    await act(async () => ask({ tab: "skills", key: "/fixture/skills/other", n: 2 }));
    expect(fixtures.read).toHaveBeenCalledTimes(2);
    expect(held()).toBeNull();
  });
});

describe("an MCP chip", () => {
  const focus: SettingsFocus = { tab: "mcp", key: "codex-user\ngithub", n: 1 };

  it("lights its own server once a fresh list replaces a cached one without it", async () => {
    fixtures.sources = [source("claude-user", "github")];
    await show("mcp", true, focus);
    expect(litRows()).toEqual([]);
    expect(held()).toEqual(focus);
    fixtures.sources = [source("claude-user", "github"), source("codex-user", "github")];
    await show("mcp", true, focus);
    expect(litRows()).toEqual(["codex-user\ngithub"]);
    expect(held()).toBeNull();
  });

  it("does not light the server again on an ordinary return to the tab", async () => {
    fixtures.sources = [source("codex-user", "github")];
    await show("mcp", true, focus);
    expect(litRows()).toEqual(["codex-user\ngithub"]);
    await show("mcp", false, focus);
    await show("mcp", true, focus);
    expect(litRows()).toEqual([]);
  });
});
