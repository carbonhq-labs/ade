// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { useOwnerProfile } from "@/hooks/useOwnerProfile";
import { invoke } from "@/lib/transport";
import type { UserProfile } from "@/lib/userProfile";
import ProfilePage, { ProfileEditor } from "./ProfilePage";

vi.mock("@/lib/transport", async (original) => ({
  ...await original<typeof import("@/lib/transport")>(),
  invoke: vi.fn(async () => null),
  listen: vi.fn(async () => () => {}),
}));

vi.mock("@/components/profile/ProfileStats", () => ({ default: () => null }));
vi.mock("@/hooks/useProfileUsage", () => ({ useProfileUsage: () => ({}) }));
const PHOTO = "data:image/png;base64,iVBORw0KGgo=";
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

function type(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}
const button = (label: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === label)!;

it("locks editing while a save is pending, so no later edit is dropped", async () => {
  let finish!: () => void;
  const saved: UserProfile[] = [];
  const onSave = vi.fn((profile: UserProfile) => {
    saved.push(profile);
    return new Promise<void>((done) => { finish = done; });
  });
  await act(async () => root.render(<ProfileEditor profile={{ name: "Ada", avatar: PHOTO }} onSave={onSave} onCancel={() => {}} />));
  const name = host.querySelector<HTMLInputElement>("input[autocomplete=name]")!;
  await act(async () => type(name, "Bea"));
  await act(async () => { host.querySelector("form")!.requestSubmit(); });

  expect(button("Saving…").disabled).toBe(true);
  expect(name.disabled).toBe(true);
  expect(button("Change photo").disabled).toBe(true);
  expect(button("Remove").disabled).toBe(true);
  // An edit attempted now goes nowhere, and the save carries what was shown when it began.
  await act(async () => type(name, "Cy"));
  await act(async () => { finish(); });
  expect(saved).toEqual([{ name: "Bea", avatar: PHOTO }]);
  expect(onSave).toHaveBeenCalledTimes(1);
});

it("unlocks editing when a save fails", async () => {
  const onSave = vi.fn(async () => { throw new Error("offline"); });
  await act(async () => root.render(<ProfileEditor profile={{ name: "Ada", avatar: null }} onSave={onSave} onCancel={() => {}} />));
  const name = host.querySelector<HTMLInputElement>("input[autocomplete=name]")!;
  await act(async () => type(name, "Bea"));
  await act(async () => { host.querySelector("form")!.requestSubmit(); });
  expect(name.disabled).toBe(false);
  expect(host.querySelector("[role=alert]")?.textContent).toContain("offline");
});

it("keeps a reopened editor and its new draft when an earlier save resolves", async () => {
  let finish!: () => void;
  await act(async () => root.render(<ProfilePage profile={{ name: "Ada", avatar: null }}
    onSave={() => new Promise<void>((done) => { finish = done; })} onClose={() => {}}
    rail={null} navigation={null} activity={() => null} fullscreen={false}
  />));
  const open = () => act(async () => button("Edit profile").click());
  const dialog = () => document.body.querySelector("[role=dialog]");
  const name = () => dialog()?.querySelector<HTMLInputElement>("input[autocomplete=name]") ?? null;
  await open();
  await act(async () => type(name()!, "Bea"));
  await act(async () => { dialog()!.querySelector("form")!.requestSubmit(); });
  const cancel = [...dialog()!.querySelectorAll("button")].find((b) => b.textContent === "Cancel")!;
  await act(async () => cancel.click());
  expect(dialog()).toBeNull();
  await open();
  await act(async () => type(name()!, "Cy"));
  expect(name()?.value).toBe("Cy");
  await act(async () => finish());
  expect(name()?.value).toBe("Cy");
});

it("closes the dialog whose save landed", async () => {
  let finish!: () => void;
  await act(async () => root.render(<ProfilePage profile={{ name: "Ada", avatar: null }}
    onSave={() => new Promise<void>((done) => { finish = done; })} onClose={() => {}}
    rail={null} navigation={null} activity={() => null} fullscreen={false}
  />));
  const dialog = () => document.body.querySelector("[role=dialog]");
  await act(async () => button("Edit profile").click());
  await act(async () => type(dialog()!.querySelector<HTMLInputElement>("input[autocomplete=name]")!, "Bea"));
  await act(async () => { dialog()!.querySelector("form")!.requestSubmit(); });
  expect(dialog()).not.toBeNull();
  await act(async () => finish());
  expect(dialog()).toBeNull();
});

it("keeps the last of two submissions when the first is still on its way", async () => {
  let server: UserProfile = { name: "Ada", avatar: null };
  const sets: { name: string; land: () => void }[] = [];
  vi.mocked(invoke).mockImplementation((async (cmd: string, args: UserProfile) => {
    if (cmd === "board_owner_profile") return server;
    if (cmd === "board_owner_profile_set") {
      return new Promise((done) => sets.push({ name: args.name, land: () => done(server = args) }));
    }
    return null;
  }) as never);
  function Page() {
    const [profile, save] = useOwnerProfile();
    return <ProfilePage profile={profile} onSave={save} onClose={() => {}}
      rail={null} navigation={null} activity={() => null} fullscreen={false} />;
  }
  const dialog = () => document.body.querySelector("[role=dialog]");
  const submit = async (name: string) => {
    await act(async () => button("Edit profile").click());
    await act(async () => type(dialog()!.querySelector<HTMLInputElement>("input[autocomplete=name]")!, name));
    await act(async () => { dialog()!.querySelector("form")!.requestSubmit(); });
  };
  try {
    await act(async () => root.render(<Page />));
    await submit("Bea");
    const cancel = [...dialog()!.querySelectorAll("button")].find((b) => b.textContent === "Cancel")!;
    await act(async () => cancel.click());
    await submit("Cy");
    // Cy waits for Bea's answer, so the server can never take them out of order.
    expect(sets.map((s) => s.name)).toEqual(["Bea"]);
    await act(async () => sets[0].land());
    expect(dialog()).not.toBeNull();
    expect(sets.map((s) => s.name)).toEqual(["Bea", "Cy"]);
    await act(async () => sets[1].land());
    expect(server.name).toBe("Cy");
    expect(dialog()).toBeNull();
    expect(host.querySelector("main h1")?.textContent).toBe("Cy");
  } finally {
    vi.mocked(invoke).mockImplementation(async () => null);
  }
});
