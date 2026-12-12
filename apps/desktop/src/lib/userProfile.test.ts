// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { invoke } from "@/lib/transport";
import { saveUserProfile, syncOwnerProfile, type UserProfile } from "./userProfile";

vi.mock("@/lib/transport", async (original) => ({
  ...await original<typeof import("@/lib/transport")>(),
  invoke: vi.fn(),
}));

const PHOTO = "data:image/png;base64,iVBORw0KGgo=";
const EMPTY: UserProfile = { name: "", avatar: null };
const mocked = vi.mocked(invoke);
// The server's profile, and whether one was ever set there: a clear counts.
let server: UserProfile;
let initialized: boolean;

beforeEach(() => {
  localStorage.clear();
  server = EMPTY;
  initialized = false;
  mocked.mockImplementation(async (cmd, args) => {
    const next = args as UserProfile;
    const keep = () => { server = { name: next.name.trim(), avatar: next.avatar || null }; initialized = true; };
    if (cmd === "board_owner_profile") return server;
    if (cmd === "board_owner_profile_set") { keep(); return server; }
    if (cmd === "board_owner_profile_adopt") {
      const adopted = !initialized;
      if (adopted) keep();
      // As the server does: the overview's owner, whose name falls back to the login.
      return { adopted, owner: { handle: "ada", name: server.name || "ada", avatar: server.avatar } };
    }
    throw new Error(`unexpected ${cmd}`);
  });
});

afterEach(() => mocked.mockReset());

const calls = (cmd: string) => mocked.mock.calls.filter(([name]) => name === cmd);

it("hands a profile kept only on this device to a server that never had one", async () => {
  saveUserProfile({ name: "Ada Okafor ", avatar: PHOTO });
  expect((await syncOwnerProfile()).profile).toEqual({ name: "Ada Okafor", avatar: PHOTO });
  expect(calls("board_owner_profile_adopt")).toHaveLength(1);
  expect(calls("board_owner_profile_set")).toHaveLength(0);
});

it("never brings back a profile cleared on another client", async () => {
  server = EMPTY;
  initialized = true;
  saveUserProfile({ name: "Ada Okafor", avatar: PHOTO });
  expect((await syncOwnerProfile()).profile).toEqual(EMPTY);
  expect(server).toEqual(EMPTY);
  expect(calls("board_owner_profile_adopt")).toHaveLength(1);
});

it("takes the server's profile over this device's cache", async () => {
  saveUserProfile({ name: "Old name", avatar: null });
  server = { name: "Ada Okafor", avatar: PHOTO };
  initialized = true;
  expect((await syncOwnerProfile()).profile).toEqual(server);
  expect(server.name).toBe("Ada Okafor");
});

it("only reads when this device holds no profile", async () => {
  expect((await syncOwnerProfile()).profile).toEqual(EMPTY);
  expect(mocked.mock.calls.map(([cmd]) => cmd)).toEqual(["board_owner_profile"]);
});

it("keeps a profile another client saved while this device's migration was on its way", async () => {
  saveUserProfile({ name: "Legacy", avatar: null });
  const delivered: (() => void)[] = [];
  const answer = mocked.getMockImplementation()!;
  mocked.mockImplementationOnce((cmd, args) => new Promise((resolve) => delivered.push(() => resolve(answer(cmd, args)))));
  const migration = syncOwnerProfile();
  // Another client saves first; the delayed migration reaches the server after it.
  server = { name: "New server name", avatar: null };
  initialized = true;
  delivered[0]();
  expect((await migration).profile).toEqual({ name: "New server name", avatar: null });
  expect(server.name).toBe("New server name");
});

it("writes no cache, leaving that to whoever accepts the answer", async () => {
  saveUserProfile({ name: "Old name", avatar: null });
  server = { name: "Ada Okafor", avatar: null };
  initialized = true;
  await syncOwnerProfile();
  expect(JSON.parse(localStorage.getItem("carbon.user-profile")!)).toEqual({ name: "Old name", avatar: null });
});

it("rejects when the server cannot read its profile", async () => {
  saveUserProfile({ name: "Ada Okafor", avatar: null });
  mocked.mockRejectedValue(new Error("unknown command: board_owner_profile"));
  await expect(syncOwnerProfile()).rejects.toThrow("unknown command");
});

it("reads the server's profile when it refuses the offered one, and never offers it again", async () => {
  saveUserProfile({ name: "Old local", avatar: PHOTO });
  server = { name: "Ada Okafor", avatar: null };
  initialized = true;
  const answer = mocked.getMockImplementation()!;
  mocked.mockImplementation(async (cmd, args) => {
    if (cmd === "board_owner_profile_adopt") throw new Error("avatar: not a PNG image");
    return answer(cmd, args);
  });
  expect(await syncOwnerProfile()).toEqual({ profile: server, offered: true });
});

it("reads the server's profile when it cannot take an offer yet, and offers again later", async () => {
  saveUserProfile({ name: "Old local", avatar: null });
  server = { name: "Ada Okafor", avatar: null };
  const answer = mocked.getMockImplementation()!;
  mocked.mockImplementation(async (cmd, args) => {
    if (cmd === "board_owner_profile_adopt") throw new Error("unknown command: board_owner_profile_adopt");
    return answer(cmd, args);
  });
  expect(await syncOwnerProfile()).toEqual({ profile: server, offered: false });
});

it("hands a migrated profile back even when the cache cannot be written", async () => {
  saveUserProfile({ name: "Ada Okafor", avatar: null });
  const full = vi.spyOn(localStorage, "setItem").mockImplementation(() => {
    throw new DOMException("quota", "QuotaExceededError");
  });
  try {
    expect(saveUserProfile({ name: "x", avatar: null })).toBe(false);
    expect((await syncOwnerProfile()).profile).toEqual({ name: "Ada Okafor", avatar: null });
  } finally {
    full.mockRestore();
  }
});
