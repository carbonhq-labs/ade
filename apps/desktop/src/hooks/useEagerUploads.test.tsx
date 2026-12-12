// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { Attachment, ServerInfo } from "@/types/events";

import { useEagerUploads } from "./useEagerUploads";

const { state, keepUploading } = vi.hoisted(() => ({
  state: { servers: [] as unknown[] },
  keepUploading: vi.fn(() => () => {}),
}));
vi.mock("@/lib/servers", () => ({ useServers: () => state.servers }));
vi.mock("@/lib/uploads", () => ({ keepUploading }));

const boat = (over: Partial<ServerInfo>): ServerInfo => ({
  id: "boat",
  name: "boat",
  named: true,
  url: "ws://127.0.0.1:7318",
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
  wake: "boat resume bx_1",
  ...over,
});
const pinned = [{ path: "/Users/me/note.txt", size: 12 }] as Attachment[];

function Composer({ server }: { server: string }) {
  useEagerUploads(server, "draft", pinned);
  return null;
}

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const show = (server: string) => act(async () => root.render(<Composer server={server} />));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  keepUploading.mockClear();
  host = document.createElement("div");
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

it("holds a sleeping machine's uploads until it connects", async () => {
  state.servers = [boat({ status: "disconnected" })];
  await show("boat");
  expect(keepUploading).not.toHaveBeenCalled();
  state.servers = [boat({ status: "waking" })];
  await show("boat");
  expect(keepUploading).not.toHaveBeenCalled();
  state.servers = [boat({ status: "connected" })];
  await show("boat");
  expect(keepUploading).toHaveBeenCalledTimes(1);
  expect(keepUploading).toHaveBeenCalledWith("boat", expect.any(Function));
});

it("uploads at once to a machine with no wake command", async () => {
  state.servers = [boat({ status: "disconnected", wake: null })];
  await show("boat");
  expect(keepUploading).toHaveBeenCalledTimes(1);
});

it("uploads nothing for this Mac", async () => {
  state.servers = [];
  await show("local");
  expect(keepUploading).not.toHaveBeenCalled();
});
