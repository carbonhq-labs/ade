// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import SettingsPage, { type SettingsTab } from "@/components/SettingsPage";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useIntegrations } from "@/hooks/useIntegrations";

const backend = vi.hoisted(() => ({ status: null as Promise<unknown> | null }));

vi.mock("@/lib/transport", async original => ({
  ...await original<typeof import("@/lib/transport")>(),
  invoke: vi.fn(async (cmd: string) => cmd === "list_servers" ? [] : cmd === "transcription_status" ? backend.status : null),
  listen: async () => () => {},
}));

const close = vi.fn();
const noop = () => {};
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

function Page() {
  const [tab, setTab] = useState<SettingsTab>("appearance");
  return <TooltipProvider>
    <SettingsPage open onClose={close} tab={tab} onTabChange={setTab} rail={null} navigation={null}
      fullscreen projects={[]} spaces={[]} profileAppearances={{}} onProfileAppearanceChange={noop}
      onProjectAppearanceChange={noop} onSetProjectSpace={noop} onRemoveProject={noop}
      onCreateSpace={noop} onRenameSpace={noop} onRemoveSpace={noop} onMoveSpace={noop} onMoveProject={noop}
      autoHidePanel={false} onAutoHidePanelChange={noop} panelSide="right" onPanelSideChange={noop}
      integrations={useIntegrations(false)} updateStatus={null} updateManual="idle" updateBlocked={false}
      onCheckUpdates={noop} onInstallUpdate={noop} updateChannel="stable" onBetaUpdatesChange={noop} cwd="" />
  </TooltipProvider>;
}

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  close.mockClear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<Page />));
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  backend.status = null;
  vi.unstubAllGlobals();
});

const search = () => host.querySelector<HTMLInputElement>('[aria-label="Search settings"]')!;
const title = () => host.querySelector("h1")!.textContent;

async function type(value: string, field = search()) {
  await act(async () => {
    field.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function press(key: string) {
  await act(async () => {
    document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
  await act(async () => { await new Promise(requestAnimationFrame); });
}

it("keeps arrow navigation across groups and clears search before leaving Settings", async () => {
  await press("End");
  expect(title()).toBe("About");
  await press("ArrowDown");
  expect(title()).toBe("Personalization");
  await type("nothing matches here");
  expect(host.querySelector('[role=status]')?.textContent).toContain("No matching settings");
  await press("Escape");
  expect(search().value).toBe("");
  expect(close).not.toHaveBeenCalled();
  await press("Escape");
  expect(close).toHaveBeenCalledOnce();
});

it("finds rows across pages without changing the open page while typing", async () => {
  await type("BETA updates");
  expect(title()).toBe("Personalization");
  await press("Enter");
  expect(title()).toBe("About");
  expect(document.activeElement?.getAttribute("data-setting")).toBe("Beta updates");
  expect(search().value).toBe("");
  await type("font size");
  await press("ArrowDown");
  await press("ArrowDown");
  expect(document.activeElement?.textContent).toBe("Code font size");
  await act(async () => (document.activeElement as HTMLButtonElement).click());
  await act(async () => { await new Promise(requestAnimationFrame); });
  expect(document.activeElement?.getAttribute("data-setting")).toBe("Code font size");
});

it("finds section headings and skips settings unavailable on this machine", async () => {
  await type("typography");
  await press("Enter");
  expect(document.activeElement?.getAttribute("data-setting")).toBe("Typography");
  for (const name of ["Wake command", "Issue tracker", "Browser"]) {
    await type(name);
    const entries = Array.from(host.querySelectorAll("nav button"), button => button.textContent);
    expect(entries).not.toContain(name);
  }
});

it("clears a stale shortcut filter before revealing the requested command", async () => {
  await type("shortcuts");
  await press("Enter");
  await type("unrelated", host.querySelector<HTMLInputElement>('[aria-label="Search shortcuts"]')!);
  await type("shortcuts zoom in");
  await press("Enter");
  expect(document.activeElement?.getAttribute("data-setting")).toBe("Zoom in");
});

it.each([true, false])("waits for microphone settings while focus stays on the page (%s)", async stay => {
  act(() => root.unmount());
  let finish!: (value: unknown) => void;
  backend.status = new Promise(resolve => { finish = resolve; });
  root = createRoot(host);
  await act(async () => root.render(<Page />));
  await type("microphone");
  await press("Enter");
  expect(document.activeElement).toBe(host.querySelector("h1"));
  if (!stay) await type("theme");
  await act(async () => { finish({ devices: [], models: [], muteWhileRecording: false }); });
  await vi.waitFor(() => {
    const row = host.querySelector('[data-setting="Microphone"]');
    expect(row).toBeTruthy();
    expect(document.activeElement).toBe(stay ? row : search());
  });
});
