// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { TooltipProvider } from "@/components/ui/tooltip";
import { useAtoms } from "@/hooks/useAtoms";
import { invoke } from "@/lib/transport";

import AtomProfile from "./AtomProfile";
import { applyMove, toggleFavorite, type AtomMove, type MoveResult } from "./atomOrder";
import type { Atom } from "./types";

vi.mock("@/lib/transport", async (original) => ({
  ...await original<typeof import("@/lib/transport")>(),
  invoke: vi.fn(),
  listen: vi.fn(async () => () => {}),
}));
vi.mock("./AtomAvatar", () => ({ default: () => null }));

const atom = (id: string, favorite: boolean): Atom => ({
  id, name: id, role: "", look: "x", harness: "claude_code", sessionId: `s-${id}`, folder: `/a/${id}`,
  template: null, created: "", routines: [], favorite,
});

/// The reviewer's repro: this client read 23 favorites, another client adds
/// the 24th, then this one asks for its own.
let server: Atom[];
/// Runs before the server applies a move: another client's write, or a failure.
let beforeMove: () => void;

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let hooks: ReturnType<typeof useAtoms>;

function Probe() {
  hooks = useAtoms(true, true);
  return null;
}

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  server = [...Array.from({ length: 23 }, (_, i) => atom(`fav${i}`, true)), atom("Newbie", false), atom("Late", false)];
  beforeMove = () => {};
  vi.mocked(invoke).mockImplementation(async (command: string, args?: unknown) => {
    if (command === "atom_list") return { root: "/a", atoms: server };
    if (command === "atom_move") {
      beforeMove();
      const next = applyMove(server, args as AtomMove);
      if (next === server) throw new Error("Favorites are full (24).");
      server = [...next];
      return null;
    }
    return null;
  });
  container = document.createElement("div");
  root = createRoot(container);
  await act(async () => root.render(<Probe />));
  await act(async () => {});
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

const find = (id: string) => hooks.inventory!.atoms.find((a) => a.id === id)!;

it("tells the reader when another client took the last place first", async () => {
  expect(hooks.inventory!.atoms.filter((a) => a.favorite)).toHaveLength(23);
  beforeMove = () => { server = [...applyMove(server, { id: "Late", favorite: true, before: null })]; };
  let result!: MoveResult;
  await act(async () => { result = await toggleFavorite(hooks.inventory!.atoms, find("Newbie"), hooks.move); });
  await act(async () => {});
  expect(result).toEqual({ ok: false, message: "Favorites are full (24). Newbie stays in the list." });
  expect(find("Newbie").favorite).toBe(false);
  expect(find("Late").favorite).toBe(true);
});

it("passes a generic failure to the reader and puts the order back", async () => {
  beforeMove = () => { throw new Error("disk full"); };
  let result!: MoveResult;
  await act(async () => { result = await toggleFavorite(hooks.inventory!.atoms, find("Newbie"), hooks.move); });
  await act(async () => {});
  expect(result).toEqual({ ok: false, message: "disk full" });
  expect(find("Newbie").favorite).toBe(false);
});

it("announces a successful add and remove", async () => {
  let result!: MoveResult;
  await act(async () => { result = await toggleFavorite(hooks.inventory!.atoms, find("Newbie"), hooks.move); });
  await act(async () => {});
  expect(result).toEqual({ ok: true, message: "Newbie added to favorites, position 24 of 24." });
  expect(find("Newbie").favorite).toBe(true);
  await act(async () => { result = await toggleFavorite(hooks.inventory!.atoms, find("fav0"), hooks.move); });
  await act(async () => {});
  expect(result).toEqual({ ok: true, message: "fav0 removed from favorites, position 1 of 2 in the list." });
});

/// The profile draws what the toggle answered: a refusal in its alert line,
/// a success in its live region.
it("shows the profile's refusal and announces its success", async () => {
  const pick = async (result: MoveResult) => {
    const profile = document.createElement("div");
    document.body.append(profile);
    const r = createRoot(profile);
    await act(async () => r.render(<TooltipProvider><AtomProfile atom={atom("Newbie", false)} presence="idle" agents={[]}
      favorite={false} onToggleFavorite={async () => result} act={async () => undefined as never} /></TooltipProvider>));
    const trigger = profile.querySelector<HTMLButtonElement>('[aria-label="Settings for Newbie"]')!;
    await act(async () => {
      trigger.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerType: "mouse" }));
    });
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) => el.textContent === "Add to favorites")!;
    await act(async () => { item.click(); });
    await act(async () => {});
    const shown = { alert: profile.querySelector('[role="alert"]')?.textContent ?? null, live: profile.querySelector("[aria-live]")?.textContent ?? null };
    await act(async () => r.unmount());
    profile.remove();
    return shown;
  };
  expect(await pick({ ok: false, message: "Favorites are full (24). Newbie stays in the list." }))
    .toEqual({ alert: "Favorites are full (24). Newbie stays in the list.", live: "" });
  expect(await pick({ ok: true, message: "Newbie added to favorites, position 24 of 24." }))
    .toEqual({ alert: null, live: "Newbie added to favorites, position 24 of 24." });
});

it("switches the Atom agent on selection without requesting a reset", async () => {
  const onSwitchAgent = vi.fn();
  const action = vi.fn();
  document.body.append(container);
  await act(async () => root.render(
    <TooltipProvider>
      <AtomProfile atom={atom("Newbie", false)} presence="idle" agents={["claude_code", "codex"]}
        favorite={false} onToggleFavorite={vi.fn()} act={action} onSwitchAgent={onSwitchAgent} />
    </TooltipProvider>,
  ));
  const trigger = container.querySelector<HTMLButtonElement>('[aria-label="Settings for Newbie"]')!;
  const item = (name: string) => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(el => el.textContent === name)!;
  await act(async () => { trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
  await act(async () => { item("Switch agent").dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })); });
  await act(async () => item("Codex").click());
  expect(onSwitchAgent).toHaveBeenCalledWith("codex");
  expect(action).not.toHaveBeenCalled();
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  container.remove();
});
