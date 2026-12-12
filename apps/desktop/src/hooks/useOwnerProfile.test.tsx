// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { invoke, listen } from "@/lib/transport";
import { readUserProfile, type UserProfile } from "@/lib/userProfile";
import { useOwnerProfile } from "./useOwnerProfile";

vi.mock("@/lib/transport", async (original) => ({
  ...await original<typeof import("@/lib/transport")>(),
  invoke: vi.fn(),
  listen: vi.fn(),
}));

const profile = (name: string): UserProfile => ({ name, avatar: null });
/** An answer the test hands back when it chooses. */
function later() {
  let resolve!: (p: UserProfile) => void;
  const promise = new Promise<UserProfile>((done) => { resolve = done; });
  return { promise, resolve };
}

let changed: (event: unknown) => void;
let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let save: (p: UserProfile) => Promise<void>;

function Probe() {
  const [shown, write] = useOwnerProfile();
  save = write;
  return <span>{shown.name}</span>;
}

const profileChanged = () => act(async () => changed({ server: "local", payload: { channels: [] } }));

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  vi.mocked(listen).mockImplementation((async (event: string, handler: typeof changed) => {
    if (event === "board_changed") changed = handler;
    return () => {};
  }) as never);
  container = document.createElement("div");
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.mocked(invoke).mockReset();
  vi.mocked(listen).mockReset();
  vi.unstubAllGlobals();
});

it("lets only the newest read land, on screen and in the cache alike", async () => {
  const old = later();
  const recent = later();
  vi.mocked(invoke).mockResolvedValueOnce(profile("Initial"))
    .mockReturnValueOnce(old.promise).mockReturnValueOnce(recent.promise);
  await act(async () => root.render(<Probe />));
  expect(container.textContent).toBe("Initial");
  await profileChanged();
  await profileChanged();
  await act(async () => recent.resolve(profile("New")));
  await act(async () => old.resolve(profile("Old")));
  expect(container.textContent).toBe("New");
  expect(readUserProfile().name).toBe("New");
});

/** A server whose profile reads are answered when the test chooses. */
function heldReads(server: { current: UserProfile }) {
  const reads: ReturnType<typeof later>[] = [];
  vi.mocked(invoke).mockImplementation((async (cmd: string, args: UserProfile) => {
    if (cmd === "board_owner_profile") {
      const read = later();
      reads.push(read);
      return read.promise;
    }
    if (cmd === "board_owner_profile_set") return server.current = args;
    throw new Error(cmd);
  }) as never);
  return reads;
}

it("never lets a read that a save overtook undo the saved profile", async () => {
  const server = { current: profile("Initial") };
  const reads = heldReads(server);
  await act(async () => root.render(<Probe />));
  await act(async () => save(profile("Saved")));
  expect(container.textContent).toBe("Saved");
  // The first read was served before the save, and answers after it.
  await act(async () => reads[0].resolve(profile("Initial")));
  expect(container.textContent).toBe("Saved");
  expect(reads).toHaveLength(2);
  await act(async () => reads[1].resolve(server.current));
  expect(container.textContent).toBe("Saved");
  expect(readUserProfile().name).toBe("Saved");
});

it("defers a change notice that lands during a save, then reads fresh", async () => {
  const reply = later();
  let server = profile("Initial");
  vi.mocked(invoke).mockImplementation((async (cmd: string) => {
    if (cmd === "board_owner_profile") return server;
    if (cmd === "board_owner_profile_set") {
      server = profile("Local save");
      return reply.promise;
    }
    throw new Error(cmd);
  }) as never);
  await act(async () => root.render(<Probe />));
  await act(async () => { void save(profile("Local save")); });
  // Another client writes, and its notice beats this save's reply.
  server = profile("Remote update");
  await profileChanged();
  expect(vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === "board_owner_profile")).toHaveLength(1);
  await act(async () => reply.resolve(profile("Local save")));
  expect(container.textContent).toBe("Remote update");
  expect(readUserProfile().name).toBe("Remote update");
});

it("reads fresh after a failed save that a change notice landed during", async () => {
  let fail!: (reason: Error) => void;
  const reply = new Promise<never>((_, reject) => { fail = reject; });
  let server = profile("Initial");
  vi.mocked(invoke).mockImplementation((async (cmd: string) => {
    if (cmd === "board_owner_profile") return server;
    if (cmd === "board_owner_profile_set") return reply;
    throw new Error(cmd);
  }) as never);
  await act(async () => root.render(<Probe />));
  let saving!: Promise<void>;
  await act(async () => { saving = save(profile("Mine")); saving.catch(() => {}); });
  server = profile("Remote update");
  await profileChanged();
  await act(async () => fail(new Error("offline")));
  await expect(saving).rejects.toThrow("offline");
  expect(container.textContent).toBe("Remote update");
});

it("still takes another client's change made after the save", async () => {
  vi.mocked(invoke).mockResolvedValueOnce(profile("Initial"))
    .mockResolvedValueOnce(profile("Saved"))
    .mockResolvedValueOnce(profile("From another client"));
  await act(async () => root.render(<Probe />));
  await act(async () => save(profile("Saved")));
  await profileChanged();
  expect(container.textContent).toBe("From another client");
  expect(readUserProfile().name).toBe("From another client");
});

it("keeps a save the server accepted when this device's storage is full", async () => {
  vi.mocked(invoke).mockResolvedValueOnce(profile("Initial")).mockResolvedValueOnce(profile("Saved"));
  await act(async () => root.render(<Probe />));
  const full = vi.spyOn(localStorage, "setItem").mockImplementation(() => {
    throw new DOMException("quota", "QuotaExceededError");
  });
  try {
    await act(async () => { await expect(save(profile("Saved"))).resolves.toBeUndefined(); });
    expect(container.textContent).toBe("Saved");
  } finally {
    full.mockRestore();
  }
});

it("still shows the server's profile when the cache cannot be written", async () => {
  const full = vi.spyOn(localStorage, "setItem").mockImplementation(() => {
    throw new DOMException("quota", "QuotaExceededError");
  });
  vi.mocked(invoke).mockResolvedValueOnce(profile("Initial")).mockResolvedValueOnce(profile("From another client"));
  try {
    await act(async () => root.render(<Probe />));
    expect(container.textContent).toBe("Initial");
    await profileChanged();
    expect(container.textContent).toBe("From another client");
  } finally {
    full.mockRestore();
  }
});

it("fails a save only when an old server leaves a full cache as the one copy", async () => {
  vi.mocked(invoke).mockResolvedValueOnce(profile("Initial"))
    .mockRejectedValueOnce(new Error("unknown command: board_owner_profile_set"));
  await act(async () => root.render(<Probe />));
  const full = vi.spyOn(localStorage, "setItem").mockImplementation(() => {
    throw new DOMException("quota", "QuotaExceededError");
  });
  try {
    await act(async () => { await expect(save(profile("Saved"))).rejects.toThrow("storage is full"); });
    expect(container.textContent).toBe("Initial");
  } finally {
    full.mockRestore();
  }
});

/** A server whose adopt fails with `refusal`, and whose read answers "Actual server". */
function refusingAdopt(refusal: string) {
  vi.mocked(invoke).mockImplementation((async (cmd: string) => {
    if (cmd === "board_owner_profile_adopt") throw new Error(refusal);
    if (cmd === "board_owner_profile") return profile("Actual server");
    throw new Error(cmd);
  }) as never);
  localStorage.setItem("carbon.user-profile", JSON.stringify({ name: "Old local", avatar: "data:image/png;base64,iVBORw0KGgo=" }));
}
const offers = () => vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === "board_owner_profile_adopt");

it("shows the server's profile when it refuses this device's offer, and never offers it again", async () => {
  refusingAdopt("avatar: not a PNG image");
  await act(async () => root.render(<Probe />));
  expect(container.textContent).toBe("Actual server");
  expect(readUserProfile().name).toBe("Actual server");
  await profileChanged();
  expect(offers()).toHaveLength(1);
});

it("shows the server's profile when it cannot take an offer yet, keeping the offer for later", async () => {
  refusingAdopt("unknown command: board_owner_profile_adopt");
  await act(async () => root.render(<Probe />));
  expect(container.textContent).toBe("Actual server");
  expect(readUserProfile().name).toBe("Old local");
  await profileChanged();
  expect(offers()).toHaveLength(2);
});

/** A server holding each save until the test lets it through, in any order. */
function heldSaves() {
  const server = { current: profile("Initial") };
  const pending: { name: string; land: () => void; fail: (reason: Error) => void }[] = [];
  vi.mocked(invoke).mockImplementation((async (cmd: string, args: UserProfile) => {
    if (cmd === "board_owner_profile") return server.current;
    if (cmd === "board_owner_profile_set") {
      return new Promise<UserProfile>((done, refuse) => pending.push({
        name: args.name,
        land: () => { server.current = args; changed({ server: "local", payload: { channels: [] } }); done(args); },
        fail: refuse,
      }));
    }
    throw new Error(cmd);
  }) as never);
  return { server, pending };
}

it("sends one save at a time, so the last one submitted is the one kept", async () => {
  const { server, pending } = heldSaves();
  await act(async () => root.render(<Probe />));
  await act(async () => { void save(profile("Bea")); void save(profile("Cy")); });
  expect(pending.map((p) => p.name)).toEqual(["Bea"]);
  await act(async () => pending[0].land());
  expect(pending.map((p) => p.name)).toEqual(["Bea", "Cy"]);
  await act(async () => pending[1].land());
  expect(server.current.name).toBe("Cy");
  expect(container.textContent).toBe("Cy");
  expect(readUserProfile().name).toBe("Cy");
});

it("sends the next save after one that failed", async () => {
  const { server, pending } = heldSaves();
  await act(async () => root.render(<Probe />));
  let first!: Promise<void>;
  await act(async () => { first = save(profile("Bea")); first.catch(() => {}); void save(profile("Cy")); });
  await act(async () => pending[0].fail(new Error("offline")));
  await expect(first).rejects.toThrow("offline");
  await act(async () => pending[1].land());
  expect(server.current.name).toBe("Cy");
  expect(container.textContent).toBe("Cy");
});
