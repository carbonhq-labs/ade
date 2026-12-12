// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TooltipProvider } from "@/components/ui/tooltip";

import ServersSettings from "./ServersSettings";

// Reviewie's reproduction for #424, through the real Settings page: two saved
// machines, and a wake save that is still out when another editor opens.
const { saved, setWake } = vi.hoisted(() => ({
  saved: ["Alpha", "Beta"].map((name) => ({
    id: name,
    name,
    named: true,
    url: "ws://localhost:9000",
    ssh: null,
    on: true,
    status: "disconnected",
    stage: null,
    error: null,
    fix: null,
    release: null,
    beta: false,
    latest: null,
    restarting: false,
    wake: "printf old" as string | null,
  })),
  setWake: vi.fn(),
}));
vi.mock("@/lib/servers", () => ({ useServers: () => saved, useLocalServer: () => null }));
vi.mock("@/lib/transport", async (original) => ({
  ...(await original<typeof import("@/lib/transport")>()),
  listen: async () => () => {},
  invoke: async (cmd: string, args: unknown) =>
    cmd === "set_server_wake" ? setWake(args) : { on: false, address: null, error: null },
}));

/// What React hears when a person types: the native setter, then `input`.
const type = (input: HTMLInputElement, text: string) => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
  input.dispatchEvent(new Event("input", { bubbles: true }));
};

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let finishSave: () => void;
let failSave: (why: string) => void;
const field = () => host.querySelector<HTMLInputElement>('input[aria-label="Wake command"]');

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setWake.mockReset().mockImplementation(
    () =>
      new Promise<void>((done, fail) => {
        finishSave = done;
        failSave = fail;
      }),
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<TooltipProvider><ServersSettings /></TooltipProvider>));
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const editOf = (id: string) => host.querySelector<HTMLButtonElement>(`[data-wake-edit="${id}"]`);
/// Picks a machine in the list, which puts its settings in the pane.
const pick = async (id: string) => act(async () => host.querySelector<HTMLButtonElement>(`[data-pick="${id}"]`)!.click());

/// Opens Alpha's editor and saves `printf alpha`, leaving the save pending.
async function startAlphaSave() {
  await pick("Alpha");
  await act(async () => editOf("Alpha")!.click());
  await act(async () => type(field()!, "printf alpha"));
  await act(async () => field()!.closest("form")!.requestSubmit());
  expect(setWake).toHaveBeenCalledWith({ id: "Alpha", wake: "printf alpha" });
}

it("locks the field while its own save runs", async () => {
  await startAlphaSave();
  expect(field()!.readOnly).toBe(true);
  await act(async () => finishSave());
  expect(field()).toBeNull();
});

it("keeps Beta's unsaved edit when Alpha's earlier save finishes", async () => {
  await startAlphaSave();
  await pick("Beta");
  await act(async () => editOf("Beta")!.click());
  await act(async () => type(field()!, "printf beta"));
  expect(field()?.value).toBe("printf beta");
  await act(async () => finishSave());
  expect(field()?.value).toBe("printf beta");
  expect(field()!.readOnly).toBe(false);
});

const cancel = () => [...host.querySelectorAll("button")].find((b) => b.textContent === "Cancel")!;

it("keeps Alpha's reopened editor when its dismissed save finishes", async () => {
  await startAlphaSave();
  expect(cancel().disabled).toBe(false);
  await act(async () => field()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  expect(field()).toBeNull();
  await act(async () => editOf("Alpha")!.click());
  await act(async () => type(field()!, "printf again"));
  await act(async () => finishSave());
  expect(field()?.value).toBe("printf again");
  expect(field()!.readOnly).toBe(false);
});

it("keeps Alpha's editor opened after Beta's when its first save finishes", async () => {
  await startAlphaSave();
  await pick("Beta");
  await act(async () => editOf("Beta")!.click());
  expect(field()?.value).toBe("printf old");
  await pick("Alpha");
  await act(async () => editOf("Alpha")!.click());
  await act(async () => type(field()!, "printf alpha again"));
  await act(async () => finishSave());
  expect(field()?.value).toBe("printf alpha again");
  expect(field()!.readOnly).toBe(false);
});

const escape = () => field()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
const alerts = () => [...host.querySelectorAll('[role="alert"]')].map((el) => el.textContent).filter(Boolean);
const FAILED = "Couldn't save the wake command: Alpha is not connected";

it("keeps a dismissed save's failure in its pane", async () => {
  await startAlphaSave();
  await act(async () => escape());
  await act(async () => failSave("Alpha is not connected"));
  expect(field()).toBeNull();
  expect(alerts()).toEqual([FAILED]);
  // Opening the editor again is the retry, so the old failure goes.
  await act(async () => editOf("Alpha")!.click());
  expect(alerts()).toEqual([]);
});

it("keeps Alpha's failed save for its pane while Beta's editor is open", async () => {
  await startAlphaSave();
  await pick("Beta");
  await act(async () => editOf("Beta")!.click());
  await act(async () => failSave("Alpha is not connected"));
  expect(field()?.value).toBe("printf old");
  expect(alerts()).toEqual([]);
  await pick("Alpha");
  expect(alerts()).toEqual([FAILED]);
});

// Switching machines unmounts the pane, field and all, so it must also close
// the editor, or a save still out lands on a field that is gone.
it("keeps a failure that lands after the reader switched machines", async () => {
  await startAlphaSave();
  await pick("Beta");
  await act(async () => failSave("Alpha is not connected"));
  await pick("Alpha");
  expect(field()).toBeNull();
  expect(alerts()).toEqual([FAILED]);
});

it("keeps what the reader types after switching away and back mid-save", async () => {
  await startAlphaSave();
  await pick("Beta");
  await pick("Alpha");
  expect(field()).toBeNull();
  await act(async () => editOf("Alpha")!.click());
  await act(async () => type(field()!, "printf typed"));
  await act(async () => finishSave());
  expect(field()?.value).toBe("printf typed");
  expect(field()!.readOnly).toBe(false);
});

describe("focus after the editor closes", () => {
  it("goes back to Edit after Save", async () => {
    await startAlphaSave();
    await act(async () => finishSave());
    expect(document.activeElement).toBe(editOf("Alpha"));
  });

  it("goes back to Edit after Escape and Cancel", async () => {
    await pick("Alpha");
    await act(async () => editOf("Alpha")!.click());
    await act(async () => escape());
    expect(document.activeElement).toBe(editOf("Alpha"));
    await act(async () => editOf("Alpha")!.click());
    await act(async () => cancel().click());
    expect(document.activeElement).toBe(editOf("Alpha"));
  });

  it("goes to Add after Clear, which takes Edit's place", async () => {
    await pick("Alpha");
    await act(async () => editOf("Alpha")!.click());
    const clear = [...host.querySelectorAll("button")].find((b) => b.textContent === "Clear")!;
    await act(async () => clear.click());
    expect(setWake).toHaveBeenCalledWith({ id: "Alpha", wake: null });
    saved[0].wake = null;
    try {
      await act(async () => finishSave());
      expect(editOf("Alpha")?.textContent).toBe("Add");
      expect(document.activeElement).toBe(editOf("Alpha"));
    } finally {
      saved[0].wake = "printf old";
    }
  });
});
