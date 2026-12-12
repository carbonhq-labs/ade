// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TooltipProvider } from "@/components/ui/tooltip";
import { useBoardOverview } from "@/hooks/useBoard";
import { applyChannelMove, type ChannelMove } from "@/lib/board/channelOrder";
import type { BoardChannel, BoardOverview } from "@/lib/board/types";
import { invoke, listen } from "@/lib/transport";

import { BoardSidebar } from "./BoardSidebar";

vi.mock("@/lib/transport", async (original) => ({
  ...await original<typeof import("@/lib/transport")>(),
  invoke: vi.fn(),
  listen: vi.fn(),
}));

const channel = (path: string, extra: Partial<BoardChannel> = {}): BoardChannel =>
  ({ path, shared: false, readers: [], unread: 0, followers: [], ...extra });
const overviewOf = (channels: BoardChannel[]): BoardOverview =>
  ({ state: "on", channels, counts: { inbox: 0, threads: 0, mentions: 0, tasks: 0 } });

let server: BoardChannel[];
/// The server's answers to moves, oldest first, each held until the test lets it go.
let queue: { move: ChannelMove; resolve: () => void; reject: (reason: Error) => void }[];
const answer = (move: ChannelMove, error?: Error) => act(async () => {
  const at = queue.findIndex((q) => q.move === move || (q.move.path === move.path && q.move.before === move.before));
  if (at < 0) throw new Error(`move ${JSON.stringify(move)} is not out`);
  const [entry] = queue.splice(at, 1);
  if (error) entry.reject(error);
  else entry.resolve();
});
let listeners: Map<string, (event: { server: string; payload: unknown }) => void>;
let moves: ChannelMove[];

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

let moveChannel: (move: ChannelMove) => Promise<unknown>;
let opened: ReturnType<typeof vi.fn<(route: unknown) => void>>;

function Harness() {
  const overview = useBoardOverview();
  moveChannel = overview.move;
  return <BoardSidebar overview={overview.data} onOpen={opened} onCreate={() => {}} onMoveChannel={overview.move} />;
}

const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 40)); });
const shown = () => [...container.querySelectorAll<HTMLElement>("[data-channel-path]")].map((el) => el.dataset.channelPath).join(" ");
const row = (path: string) => container.querySelector<HTMLElement>(`[data-channel-path="${path}"]`)!;
const said = () => container.querySelector("[aria-live]")?.textContent ?? "";
const alert = () => container.querySelector('[role="alert"]')?.textContent ?? null;
const key = (k: string) => act(async () => {
  document.dispatchEvent(new KeyboardEvent("keydown", { key: k, altKey: true, bubbles: true }));
});

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  server = [channel("a"), channel("b"), channel("c"), channel("atoms/buildie", { atomId: "buildie" }), channel("old", { archived: { at: "", purgeAt: "" } })];
  queue = [];
  opened = vi.fn<(route: unknown) => void>();
  moves = [];
  listeners = new Map();
  vi.mocked(listen).mockImplementation((async (name: string, handler: never) => {
    listeners.set(name, handler);
    return () => {};
  }) as never);
  vi.mocked(invoke).mockImplementation((async (command: string, args?: unknown) => {
    if (command === "board_overview") return overviewOf(server);
    if (command === "board_channel_move") {
      const move = args as ChannelMove;
      moves.push(move);
      await new Promise<void>((resolve, reject) => { queue.push({ move, resolve, reject }); });
      server = [...applyChannelMove(server, move)];
      return overviewOf(server);
    }
    return null;
  }) as never);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(<TooltipProvider><Harness /></TooltipProvider>));
  await settle();
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("lists only the Channels section, in the overview's order", () => {
  expect(shown()).toBe("a b c");
  const inbox = [...container.querySelectorAll("button")].find((b) => b.textContent?.includes("Inbox"))!;
  expect(inbox.hasAttribute("aria-keyshortcuts")).toBe(false);
  expect(row("a").getAttribute("aria-keyshortcuts")).toBe("Alt+ArrowUp Alt+ArrowDown");
});

it("draws ⌥↑ before the server answers, then takes its overview and announces", async () => {
  await act(async () => row("c").focus());
  await key("ArrowUp");
  expect(moves).toEqual([{ path: "c", before: "b" }]);
  expect(shown()).toBe("a c b");
  // The server's answer wins: here it also carries a channel made meanwhile.
  server = [...server, channel("d")];
  await answer(moves[moves.length - 1]);
  await settle();
  expect(shown()).toBe("a c b d");
  expect(said()).toBe("c moved to position 2 of 4 in Channels.");
  expect(document.activeElement).toBe(row("c"));
});

it("moves down with ⌥↓ and does nothing past either end", async () => {
  await act(async () => row("a").focus());
  await key("ArrowDown");
  expect(moves).toEqual([{ path: "a", before: "c" }]);
  await answer(moves[moves.length - 1]);
  await settle();
  expect(shown()).toBe("b a c");
  await act(async () => row("c").focus());
  await key("ArrowDown");
  expect(moves).toHaveLength(1);
});

it("ignores ⌥↑ when no channel row has focus", async () => {
  const inbox = [...container.querySelectorAll("button")].find((b) => b.textContent?.includes("Inbox"))!;
  await act(async () => inbox.focus());
  await key("ArrowUp");
  expect(moves).toEqual([]);
});

it("puts the order back and shows the reason when the server refuses", async () => {
  await act(async () => row("b").focus());
  await key("ArrowUp");
  expect(shown()).toBe("b a c");
  await answer(moves[0], new Error("An Atom cannot reorder channels."));
  await settle();
  expect(shown()).toBe("a b c");
  expect(alert()).toBe("Could not move b. An Atom cannot reorder channels. b is at position 2 of 3 in Channels.");
  expect(said()).toBe("");
});

it("announces where the server put an accepted move, and where the row is after the next one is refused", async () => {
  await act(async () => row("a").focus());
  await key("ArrowDown");
  await key("ArrowDown");
  expect(shown()).toBe("b c a");
  await answer({ path: "a", before: "c" });
  await settle();
  // The second move still draws, but the server has only said position 2.
  expect(shown()).toBe("b c a");
  expect(said()).toBe("a moved to position 2 of 3 in Channels.");
  await answer({ path: "a", before: null }, new Error("Move refused."));
  await settle();
  expect(shown()).toBe("b a c");
  expect(alert()).toBe("Could not move a. Move refused. a is at position 2 of 3 in Channels.");
  expect(said()).toBe("a moved to position 2 of 3 in Channels.");
});

it("keeps a read that lands mid-move from drawing the old order", async () => {
  await act(async () => row("c").focus());
  await key("ArrowUp");
  // Another client's change asks for a read while the move is still out.
  await act(async () => listeners.get("board_changed")!({ server: "local", payload: {} }));
  await settle();
  expect(shown()).toBe("a c b");
  const reads = vi.mocked(invoke).mock.calls.filter(([command]) => command === "board_overview").length;
  await answer(moves[moves.length - 1]);
  await settle();
  expect(shown()).toBe("a c b");
  // The skipped read is made once the move lets go.
  expect(vi.mocked(invoke).mock.calls.filter(([command]) => command === "board_overview").length).toBe(reads + 1);
});

it("moves from the row's menu, with the end item disabled", async () => {
  const open = async (path: string) => act(async () => {
    row(path).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 10, clientY: 10 }));
  });
  const item = (label: string) => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) => el.textContent?.startsWith(label))!;
  await open("a");
  expect(item("Move up").hasAttribute("data-disabled")).toBe(true);
  await act(async () => item("Move down").click());
  expect(moves).toEqual([{ path: "a", before: "c" }]);
  expect(shown()).toBe("b a c");
  await answer(moves[moves.length - 1]);
  await settle();
  expect(said()).toBe("a moved to position 2 of 3 in Channels.");
  expect(document.activeElement).toBe(row("a"));
});

it("puts focus on the menu's own row when it is dismissed, not the row focused before", async () => {
  await act(async () => row("a").focus());
  await act(async () => {
    row("b").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 10, clientY: 10 }));
  });
  const menu = document.querySelector<HTMLElement>('[role="menu"]')!;
  expect(menu).not.toBeNull();
  await act(async () => {
    (document.activeElement ?? menu).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  await settle();
  expect(document.querySelector('[role="menu"]')).toBeNull();
  expect(moves).toEqual([]);
  expect(document.activeElement).toBe(row("b"));
  await key("ArrowUp");
  expect(moves).toEqual([{ path: "b", before: "a" }]);
});

it("drags a row, drawing a drop line, and drops it where the line was", async () => {
  // happy-dom lays nothing out: give the list and its rows 30px each.
  const list = row("a").parentElement!;
  const rect = (top: number, height: number) => ({ top, bottom: top + height, left: 0, right: 200, width: 200, height, x: 0, y: top, toJSON() {} }) as DOMRect;
  list.getBoundingClientRect = () => rect(0, 90);
  ["a", "b", "c"].forEach((path, i) => { row(path).getBoundingClientRect = () => rect(i * 30, 30); });

  const pointer = (type: string, y: number, target: EventTarget = window) => act(async () => {
    target.dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, pointerId: 1, clientX: 50, clientY: y }));
  });
  await pointer("pointerdown", 5, row("a"));
  await pointer("pointermove", 40);
  // Over b's top half: a would land in front of b, where it already sits.
  expect(document.querySelector(".board-drop-line")).toBeNull();
  expect(document.querySelector(".board-drag-ghost")?.textContent).toBe("a");
  await pointer("pointermove", 70);
  const line = document.querySelector<HTMLElement>(".board-drop-line")!;
  expect(line.style.top).toBe("59px");
  await pointer("pointerup", 70);
  expect(document.querySelector(".board-drop-line")).toBeNull();
  expect(moves).toEqual([{ path: "a", before: "c" }]);
  expect(shown()).toBe("b a c");
});

it("drops nothing on Escape", async () => {
  const list = row("a").parentElement!;
  list.getBoundingClientRect = () => ({ top: 0, bottom: 90, left: 0, right: 200, width: 200, height: 90 }) as DOMRect;
  await act(async () => {
    row("a").dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerId: 1, clientX: 50, clientY: 5 }));
    window.dispatchEvent(new PointerEvent("pointermove", { pointerId: 1, clientX: 50, clientY: 85 }));
  });
  await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
  await act(async () => { window.dispatchEvent(new PointerEvent("pointerup", { pointerId: 1, clientX: 50, clientY: 85 })); });
  expect(moves).toEqual([]);
  expect(document.querySelector(".board-drag-ghost")).toBeNull();
});

describe("a drag's end", () => {
  // happy-dom lays nothing out: the list spans x 0–200, its rows 30px each.
  const lay = () => {
    const rect = (top: number, height: number) => ({ top, bottom: top + height, left: 0, right: 200, width: 200, height, x: 0, y: top, toJSON() {} }) as DOMRect;
    row("a").parentElement!.getBoundingClientRect = () => rect(0, 90);
    ["a", "b", "c"].forEach((path, i) => { row(path).getBoundingClientRect = () => rect(i * 30, 30); });
  };
  const pointer = (type: string, x: number, y: number, target: EventTarget = window) => act(async () => {
    target.dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, pointerId: 1, clientX: x, clientY: y }));
  });
  /// Carries a to a place that would move it, in front of c.
  const carry = async () => {
    lay();
    await pointer("pointerdown", 50, 5, row("a"));
    await pointer("pointermove", 50, 70);
    expect(document.querySelector(".board-drop-line")).not.toBeNull();
  };

  it("drops nothing when the button comes up outside the list", async () => {
    await carry();
    await pointer("pointerup", 500, 70);
    expect(moves).toEqual([]);
    expect(shown()).toBe("a b c");
    expect(document.querySelector(".board-drag-ghost")).toBeNull();
    expect(document.body.classList.contains("session-drag")).toBe(false);
  });

  it("drops where the button comes up, not at the last move", async () => {
    await carry();
    await pointer("pointerup", 50, 85);
    expect(moves).toEqual([{ path: "a", before: null }]);
  });

  it("judges a drop against the order at release when another client moved meanwhile", async () => {
    await carry();
    // Another client puts b first while a is carried.
    server = [...applyChannelMove(server, { path: "b", before: "a" })];
    await act(async () => listeners.get("board_changed")!({ server: "local", payload: {} }));
    await settle();
    expect(shown()).toBe("b a c");
    const rect = (top: number) => ({ top, bottom: top + 30, left: 0, right: 200, width: 200, height: 30, x: 0, y: top, toJSON() {} }) as DOMRect;
    ["b", "a", "c"].forEach((path, i) => { row(path).getBoundingClientRect = () => rect(i * 30); });
    await pointer("pointermove", 50, 5);
    expect(document.querySelector(".board-drop-line")).not.toBeNull();
    await pointer("pointerup", 50, 5);
    expect(moves).toEqual([{ path: "a", before: "b" }]);
    expect(shown()).toBe("a b c");
  });

  it("ends the gesture when the pointer capture is lost", async () => {
    await carry();
    await act(async () => { row("a").dispatchEvent(new PointerEvent("lostpointercapture", { pointerId: 1 })); });
    expect(document.querySelector(".board-drag-ghost")).toBeNull();
    expect(document.body.classList.contains("session-drag")).toBe(false);
    await pointer("pointerup", 50, 70);
    expect(moves).toEqual([]);
  });

  it("swallows the click of a release held past an Escape, and only that one", async () => {
    await carry();
    await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
    expect(document.querySelector(".board-drag-ghost")).toBeNull();
    // The button stays down a while before it comes up over the row.
    await settle();
    await act(async () => {
      row("a").dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 1, clientX: 50, clientY: 5 }));
      row("a").click();
    });
    expect(opened).not.toHaveBeenCalled();
    expect(moves).toEqual([]);
    await settle();
    await act(async () => row("a").click());
    expect(opened).toHaveBeenCalledTimes(1);
  });

  it("clears the gesture when the sidebar unmounts mid-drag", async () => {
    await carry();
    expect(document.body.classList.contains("session-drag")).toBe(true);
    const frames = vi.spyOn(window, "requestAnimationFrame");
    await act(async () => root.render(null));
    expect(document.querySelector(".board-drag-ghost")).toBeNull();
    expect(document.body.classList.contains("session-drag")).toBe(false);
    // Nothing is left listening or scrolling: the edge-scroll loop stops and a
    // later pointer event neither restarts the drag nor drops.
    frames.mockClear();
    await act(async () => { await new Promise((done) => setTimeout(done, 60)); });
    expect(frames).not.toHaveBeenCalled();
    await pointer("pointermove", 50, 80);
    expect(document.body.classList.contains("session-drag")).toBe(false);
    await pointer("pointerup", 50, 70);
    expect(moves).toEqual([]);
    frames.mockRestore();
  });
});

describe("overlapping moves", () => {
  const failed = new Error("refused");
  // Four channels, read in as another client's change would be.
  beforeEach(async () => {
    server = ["a", "b", "c", "d"].map((p) => channel(p));
    await act(async () => listeners.get("board_changed")!({ server: "local", payload: {} }));
    await settle();
  });
  const send = (move: ChannelMove) => {
    let done: Promise<unknown>;
    return act(async () => { done = moveChannel(move).catch((e) => e); }).then(() => done!);
  };

  it("drops a refused move from under a later one still pending", async () => {
    await send({ path: "a", before: null });
    await send({ path: "b", before: null });
    expect(shown()).toBe("c d a b");
    await answer({ path: "a", before: null }, failed);
    expect(shown()).toBe("a c d b");
    await answer({ path: "b", before: null });
    await settle();
    expect(shown()).toBe("a c d b");
  });

  it("keeps a later move of the same row when the first is refused", async () => {
    await send({ path: "a", before: null });
    await send({ path: "a", before: "c" });
    expect(shown()).toBe("b a c d");
    await answer({ path: "a", before: null }, failed);
    expect(shown()).toBe("b a c d");
    await answer({ path: "a", before: "c" });
    await settle();
    expect(shown()).toBe("b a c d");
  });

  it("keeps the first move of the same row when the later one is refused", async () => {
    await send({ path: "a", before: null });
    await send({ path: "a", before: "c" });
    expect(shown()).toBe("b a c d");
    await answer({ path: "a", before: null });
    expect(shown()).toBe("b a c d");
    await answer({ path: "a", before: "c" }, failed);
    await settle();
    expect(shown()).toBe("b c d a");
  });

  it("replays a queued move over an earlier answer", async () => {
    await send({ path: "a", before: null });
    await send({ path: "b", before: "a" });
    expect(shown()).toBe("c d b a");
    await answer({ path: "a", before: null });
    expect(shown()).toBe("c d b a");
    await answer({ path: "b", before: "a" });
    await settle();
    expect(shown()).toBe("c d b a");
  });

  it("sends one write at a time and draws the queued ones at once", async () => {
    await send({ path: "a", before: null });
    await send({ path: "b", before: null });
    await send({ path: "c", before: "a" });
    expect(shown()).toBe("d c a b");
    expect(moves).toEqual([{ path: "a", before: null }]);
    await answer({ path: "a", before: null });
    expect(moves).toHaveLength(2);
    await answer({ path: "b", before: null });
    expect(moves).toHaveLength(3);
    await answer({ path: "c", before: "a" });
    await settle();
    expect(shown()).toBe("d c a b");
  });

  /// The server runs each request on its own task and answers from its own
  /// snapshot, so two writes out at once could run in either order, or answer
  /// in either order. Sent one at a time, neither can happen.
  const server_runs_late = () => {
    const runs: (() => void)[] = [];
    vi.mocked(invoke).mockImplementation((async (command: string, args?: unknown) => {
      if (command === "board_overview") return overviewOf(server);
      if (command === "board_channel_move") {
        moves.push(args as ChannelMove);
        return new Promise((done) => runs.push(() => {
          server = [...applyChannelMove(server, args as ChannelMove)];
          done(overviewOf(server));
        }));
      }
      return null;
    }) as never);
    return runs;
  };
  const sidebarOf = () => server.filter((c) => !c.atomId && !c.archived).map((c) => c.path).join(" ");

  it("cannot have its writes run out of order on the server, and announces the order it ends on", async () => {
    const runs = server_runs_late();
    await act(async () => row("a").focus());
    await key("ArrowDown");
    await act(async () => row("d").focus());
    await key("ArrowUp");
    expect(shown()).toBe("b a d c");
    // The second write is not out yet, so the server has nothing to run first.
    // Run first, d before c then a before c would leave b d a c.
    expect(runs).toHaveLength(1);
    await act(async () => runs[0]());
    expect(runs).toHaveLength(2);
    await act(async () => runs[1]());
    await settle();
    await act(async () => listeners.get("board_changed")!({ server: "local", payload: {} }));
    await settle();
    expect(sidebarOf()).toBe("b a d c");
    expect(shown()).toBe("b a d c");
    expect(said()).toBe("d moved to position 3 of 4 in Channels.");
  });

  it("cannot take an older write's answer after a newer one, and announces where the server put it", async () => {
    const runs = server_runs_late();
    // a steps down twice from the keyboard.
    await act(async () => row("a").focus());
    await key("ArrowDown");
    await key("ArrowDown");
    expect(shown()).toBe("b c a d");
    expect(runs).toHaveLength(1);
    await act(async () => runs[0]());
    await act(async () => runs[1]());
    await settle();
    expect(sidebarOf()).toBe("b c a d");
    expect(shown()).toBe("b c a d");
    expect(said()).toBe("a moved to position 3 of 4 in Channels.");
  });

  it("puts the confirmed order back when every pending move is refused", async () => {
    await send({ path: "d", before: "a" });
    await send({ path: "c", before: "d" });
    expect(shown()).toBe("c d a b");
    await answer({ path: "d", before: "a" }, failed);
    await answer({ path: "c", before: "d" }, failed);
    await settle();
    expect(shown()).toBe("a b c d");
  });
});
