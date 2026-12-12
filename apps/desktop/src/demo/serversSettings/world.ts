import { emit } from "@tauri-apps/api/event";
import { useSyncExternalStore } from "react";
import type { RemoteAccess, ServerInfo } from "@/types/events";

/// Every server the page draws, This Mac's remote access, and what the reader
/// did to them. One store for all four variants, so a switch flipped in one
/// reads the same in the next, and the real page hears it as events.
export type World = { servers: ServerInfo[]; local: ServerInfo; remote: RemoteAccess };

const base = {
  named: true, ssh: null, on: true, status: "connected", stage: null, error: null, fix: null,
  release: "0.14.5", beta: false, latest: null, restarting: false, wake: null,
} satisfies Omit<ServerInfo, "id" | "name" | "url">;

const server = (over: Partial<ServerInfo> & Pick<ServerInfo, "id" | "name" | "url">): ServerInfo => ({ ...base, ...over });

const ADDRESS = "wss://mbp-4c1e.opentunnel.xyz";
export const TOKEN = "9f2c1d7a5be04e6c8d3f7a1b2c4e6f8091a2b3c4d5e6f708192a3b4c5d6e7f80";

/// The rows a reader with a few machines has: one behind on its channel, one
/// waiting to restart onto an update, one asleep with a wake command, one whose
/// login asks about a host key, one switched off.
function initial(): World {
  return {
    local: server({ id: "local", name: "This Mac", url: "ws://127.0.0.1:7317" }),
    remote: { on: true, address: ADDRESS, error: null },
    servers: [
      server({ id: "vps", name: "vps", url: "ws://127.0.0.1:41022", ssh: "ssh root@203.0.113.7", release: "0.14.4", latest: "0.14.5" }),
      server({
        id: "studio", name: "Mac Studio", url: "wss://studio-7f2a.opentunnel.xyz", beta: true,
        release: "0.15.0-beta.2", restarting: true, wake: "boat resume bx_4zkx5a6c",
      }),
      server({
        id: "gpu", name: "gpu-box", url: "ws://127.0.0.1:41023", ssh: "ssh ubuntu@gpu.internal", status: "disconnected",
        release: null, error: "Couldn't reach gpu.internal: the connection timed out.",
        wake: "aws ec2 start-instances --instance-ids i-0abc12de",
      }),
      server({
        id: "staging", name: "staging", url: "ws://127.0.0.1:41024", ssh: "ssh deploy@staging.example.com",
        status: "disconnected", release: null, error: "This Mac has never connected to staging.example.com.",
        fix: { kind: "trust_host", host: "staging.example.com", keyType: "ED25519", fingerprint: "SHA256:q3Vz0d0hX1m4gQ7a8m3t0yWkP6xvE2c9H1rJbL5nT4s" },
      }),
      server({ id: "laptop", name: "old-laptop", named: false, url: "wss://laptop-21b9.opentunnel.xyz", on: false, status: "disconnected", release: "0.13.0" }),
    ],
  };
}

let world = initial();
const listeners = new Set<() => void>();

function commit(next: Partial<World>) {
  world = { ...world, ...next };
  for (const listener of listeners) listener();
  // The real page listens for these, as it does for Rust.
  void emit("servers_changed", world.servers);
  void emit("local_server_changed", world.local);
  void emit("remote_access_changed", world.remote);
}

const patch = (id: string, over: Partial<ServerInfo>) =>
  commit({ servers: world.servers.map((s) => (s.id === id ? { ...s, ...over } : s)) });
const find = (id: string) => world.servers.find((s) => s.id === id);
const later = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export const getWorld = () => world;

export function useWorld(): World {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getWorld,
  );
}

/// What the page's commands do to the world. A connect takes a second, the
/// GPU box never answers, and staging answers once its host key is trusted.
export const act = {
  reset: () => commit(initial()),
  emptyList: () => commit({ servers: [] }),
  async setOn(id: string, on: boolean) {
    if (!on) return patch(id, { on: false, status: "disconnected", stage: null, error: null, fix: null });
    const was = find(id);
    patch(id, { on: true, status: was?.wake ? "waking" : "connecting", stage: "connecting", error: null, fix: null });
    await later(1200);
    if (id === "gpu") return patch(id, { status: "disconnected", stage: null, error: "Ran the wake command, but gpu.internal still didn't answer after 90s." });
    if (id === "staging" && was?.fix?.kind === "trust_host") return patch(id, { status: "disconnected", stage: null, error: was.error, fix: was.fix });
    patch(id, { status: "connected", stage: null, release: find(id)?.release ?? "0.14.5" });
  },
  async trust(id: string) {
    patch(id, { fix: null, error: null });
    await act.setOn(id, true);
  },
  rename: (id: string, name: string) => {
    const s = find(id);
    if (!s) return;
    const host = s.ssh ? s.ssh.split("@").pop()! : new URL(s.url).hostname.split(".")[0];
    patch(id, { name: name.trim() || host, named: !!name.trim() });
  },
  setWake: (id: string, wake: string | null) => patch(id, { wake: wake?.trim() || null }),
  setBeta: (id: string, beta: boolean) => {
    patch(id, { beta, latest: beta ? "0.15.0-beta.3" : null });
  },
  async check(id: string): Promise<string | null> {
    await later(700);
    const s = find(id);
    if (!s) return null;
    const latest = s.beta ? "0.15.0-beta.3" : s.release === "0.14.5" ? null : "0.14.5";
    if (latest) patch(id, { latest });
    return latest;
  },
  ignore: (id: string) => patch(id, { latest: null }),
  async update(id: string) {
    await later(1400);
    patch(id, { latest: null, restarting: true });
  },
  restartNow: (id: string) => {
    const s = find(id);
    patch(id, { restarting: false, release: s?.beta ? "0.15.0-beta.3" : "0.14.5" });
  },
  remove: (id: string) => commit({ servers: world.servers.filter((s) => s.id !== id) }),
  async setRemote(on: boolean) {
    if (!on) return commit({ remote: { on: false, address: null, error: null } });
    commit({ remote: { on: true, address: null, error: null } });
    await later(1600);
    commit({ remote: { on: true, address: ADDRESS, error: null } });
  },
};

/// What a variant says about a server in a word or two, and the colour of
/// its mark. Waking and connecting share yellow; a refusal is red, where the
/// current page leaves it grey beside an off one.
export type Tone = "ok" | "busy" | "bad" | "off";

export function statusOf(s: ServerInfo): { label: string; tone: Tone } {
  if (!s.on) return { label: "Off", tone: "off" };
  if (s.status === "waking") return { label: "Waking…", tone: "busy" };
  if (s.status === "connecting") return { label: "Connecting…", tone: "busy" };
  if (s.status === "disconnected") return { label: s.fix?.kind === "trust_host" ? "Needs your OK" : "Can't connect", tone: "bad" };
  if (s.restarting) return { label: "Restarts when idle", tone: "ok" };
  return { label: "Connected", tone: "ok" };
}

/// The address a reader typed: the SSH line, or the tunnel's URL.
export const addressOf = (s: ServerInfo) => s.ssh ?? s.url;
