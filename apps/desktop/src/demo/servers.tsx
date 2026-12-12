// The whole app against two real `carbon-serve`s, in a plain browser: one stands
// in for the in-process core, the other is a remote server. Tauri's IPC is
// mocked, and the mock does in the page what `servers.rs` does in Rust — so
// everything above the transport is the shipping code, talking to real agents.
//
//   CARBON_HOME=/tmp/l carbon-serve --port 7320 &       # "Local Server"
//   CARBON_HOME=/tmp/r carbon-serve --port 7318 &       # a remote one
//   open "/demo/servers.html?local=$(cat /tmp/l/serve-token)&remote=$(cat /tmp/r/serve-token)"
//
// `&localUrl=` and `&remoteUrl=` move them; put a TCP proxy in front of the
// remote and kill it to watch the app lose and regain a server mid-turn.

import { emit } from "@tauri-apps/api/event";
import { mockConvertFileSrc, mockIPC } from "@tauri-apps/api/mocks";
import React from "react";
import ReactDOM from "react-dom/client";
import "streamdown/styles.css";

import type { BrowserTab } from "@/lib/browser";
import type { ServerInfo } from "@/types/events";

const query = new URLSearchParams(location.search);

type Call = { resolve: (v: unknown) => void; reject: (e: unknown) => void };

/// One socket to a `carbon-serve`, reopened a second after any drop.
function connect(url: string, token: string, onEvent: (event: string, payload: unknown) => void, onStatus: (s: ServerInfo["status"], error?: string) => void) {
  let ws: WebSocket | null = null;
  let admitted = false;
  let next = 0;
  // Turned off from Settings: the socket closes and nothing reopens it.
  let off = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  const pending = new Map<number, Call>();
  const open = () => {
    clearTimeout(retry);
    if (off) return;
    onStatus("connecting");
    admitted = false;
    ws = new WebSocket(url);
    ws.onopen = () => ws!.send(JSON.stringify({ v: 1, token }));
    ws.onmessage = ({ data }) => {
      const frame = JSON.parse(data);
      if (!admitted) {
        if ("err" in frame) return onStatus("disconnected", frame.err);
        admitted = true;
        return onStatus("connected");
      }
      if ("id" in frame) {
        const call = pending.get(frame.id);
        pending.delete(frame.id);
        if ("err" in frame) call?.reject(frame.err);
        else call?.resolve(frame.ok);
      } else onEvent(frame.event, frame.payload);
    };
    ws.onclose = () => {
      for (const call of pending.values()) call.reject("connection lost");
      pending.clear();
      onStatus("disconnected", off ? undefined : "connection lost");
      if (!off) retry = setTimeout(open, 1000);
    };
  };
  // Next tick, so a caller's `onStatus` can name what this returns.
  setTimeout(open);
  return {
    call(cmd: string, args: unknown): Promise<unknown> {
      if (!ws || !admitted) return Promise.reject(`${url} is not connected`);
      const id = ++next;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        ws!.send(JSON.stringify({ id, cmd, args }));
      });
    },
    reconnect: () => ws?.close(),
    /// `set_server_on`: off closes for good, on reopens — or, for a socket
    /// still open, cycles it, which is what Try again asks for.
    setOn(on: boolean) {
      off = !on;
      clearTimeout(retry);
      if (on && (!ws || ws.readyState === WebSocket.CLOSED)) open();
      else ws?.close();
    },
  };
}

const local = connect(
  query.get("localUrl") ?? "ws://127.0.0.1:7320",
  query.get("local") ?? "",
  (event, payload) => void emit(event, payload),
  () => {},
);

/// `waking` is a wake in flight, shared by every send that meets it;
/// `wakeFailed` the last one's failure, kept on the row as `servers.rs` keeps it.
type Remote = { info: ServerInfo; conn: ReturnType<typeof connect>; waking: Promise<void> | null; wakeFailed: string | null };
const remotes: Remote[] = [];
/// The row as `servers.rs`' `info` draws it: waking until the server answers,
/// then a failed wake's message on a disconnected row until the next wake.
function view(r: Remote): ServerInfo {
  if (r.info.status === "connected") return r.info;
  if (r.waking) return { ...r.info, status: "waking" };
  if (r.wakeFailed) return { ...r.info, status: "disconnected", error: r.wakeFailed };
  return r.info;
}
const announce = () => void emit("servers_changed", remotes.map(view));

function addRemote(url: string, token: string, name: string, id = crypto.randomUUID().slice(0, 8), wake: string | null = null): ServerInfo {
  const info: ServerInfo = { id, name, named: true, url, ssh: null, on: true, status: "connecting", stage: null, error: null, fix: null, release: null, beta: false, latest: null, restarting: false, wake };
  const remote: Remote = {
    waking: null,
    wakeFailed: null,
    info,
    conn: connect(
      url,
      token,
      (event, payload) => void emit("server_event", { server: id, event, payload }),
      (status, error) => {
        remote.info = { ...remote.info, status, error: error ?? null };
        if (status === "connected") remote.wakeFailed = null;
        announce();
      },
    ),
  };
  remotes.push(remote);
  return info;
}

if (query.get("remote")) {
  addRemote(query.get("remoteUrl") ?? "ws://127.0.0.1:7319", query.get("remote")!, query.get("remoteName") ?? "vps", "vps1", query.get("remoteWake"));
}

/// `servers.rs`' `wake_if_asleep`, as far as a page can go. A page cannot run
/// the command, so this marks the row waking and waits for the server to
/// answer: run the command by hand beside the demo. `?wakeFails=<stderr>`
/// stands in for a command exiting non-zero, `?wakeSeconds=` shortens the
/// 180 s budget. The sentences are `wake.rs`' own.
function wakeIfAsleep(remote: Remote): Promise<void> {
  const { name, wake, on, status } = remote.info;
  if (!wake || !on || status === "connected") return Promise.resolve();
  remote.waking ??= (async () => {
    remote.wakeFailed = null;
    announce();
    const fails = query.get("wakeFails");
    if (fails) {
      await new Promise((r) => setTimeout(r, 2500));
      throw `The wake command for ${name}, \`${wake}\`, exited with code 3:\n  ${fails}`;
    }
    const seconds = Number(query.get("wakeSeconds") ?? 180);
    const deadline = Date.now() + seconds * 1000;
    while (remote.info.status !== "connected") {
      if (Date.now() > deadline) throw `${name} did not answer within ${seconds} s of running its wake command \`${wake}\`.`;
      await new Promise((r) => setTimeout(r, 250));
    }
  })()
    .catch((e) => {
      remote.wakeFailed = String(e);
      throw e;
    })
    .finally(() => {
      remote.waking = null;
      announce();
    });
  return remote.waking;
}

/// A stand-in for the app's Chromium, which a page cannot embed: each
/// session's tab list, reported as CEF reports it, so a link clicked here
/// has a tab to land in and the strips show where it went. Pages draw nothing.
const fakeTabs = new Map<string, BrowserTab[]>();

/// The icon a page declares, which is what CEF reports as a tab's favicon.
/// Read off the page where it lets this origin (a local fixture sending
/// CORS headers); any other page reports none, as before.
async function declaredIcon(url: string): Promise<string> {
  try {
    const html = await (await fetch(url)).text();
    const href = new DOMParser().parseFromString(html, "text/html").querySelector('link[rel~="icon"]')?.getAttribute("href");
    return href ? new URL(href, url).href : "";
  } catch {
    return "";
  }
}
let fakeTabId = 0;
function fakeBrowser(cmd: string, a: Record<string, unknown>): { handled: boolean; value?: unknown } {
  const sessionId = String(a.sessionId ?? "");
  const tabs = fakeTabs.get(sessionId) ?? [];
  const report = (next: BrowserTab[]) => {
    fakeTabs.set(sessionId, next);
    void emit("browser_tabs", { sessionId, tabs: next });
  };
  switch (cmd) {
    case "browser_open": {
      const url = String(a.url);
      const title = url.replace(/^https?:\/\//, "");
      const lit = tabs.find((t) => t.active);
      if (lit && !a.newTab) {
        report(tabs.map((t) => (t.active ? { ...t, url, title } : t)));
      } else {
        // A background tab stays unlit unless nothing is lit yet, as CEF's does.
        const active = !a.background || !lit;
        const tab: BrowserTab = { id: ++fakeTabId, url, title, favicon: "", loading: false, active, canGoBack: false, canGoForward: false, error: null };
        report([...tabs.map((t) => (active ? { ...t, active: false } : t)), tab]);
        void declaredIcon(url).then((favicon) => {
          if (favicon) report((fakeTabs.get(sessionId) ?? []).map((t) => (t.id === tab.id ? { ...t, favicon } : t)));
        });
      }
      return { handled: true, value: null };
    }
    case "browser_tabs":
      return { handled: true, value: tabs };
    case "browser_activate":
      report(tabs.map((t) => ({ ...t, active: t.id === a.id })));
      return { handled: true, value: null };
    case "browser_close": {
      const at = tabs.findIndex((t) => t.id === a.id);
      const rest = tabs.filter((t) => t.id !== a.id);
      const next = tabs[at]?.active ? rest.map((t, i) => ({ ...t, active: i === Math.min(at, rest.length - 1) })) : rest;
      report(next);
      return { handled: true, value: null };
    }
    case "browser_layout":
    case "browser_nav":
    case "browser_devtools":
      return { handled: true, value: null };
    default:
      return { handled: false };
  }
}

mockConvertFileSrc("macos");
// A page cannot read `asset://`, so a local file is fetched through the stand-in
// server's own `/file` route, which is what the app does when it runs in a browser.
{
  const base = (query.get("localUrl") ?? "ws://127.0.0.1:7320").replace(/^ws/, "http").replace(/\/+$/, "");
  const internals = (window as unknown as { __TAURI_INTERNALS__: { convertFileSrc: (path: string) => string } }).__TAURI_INTERNALS__;
  internals.convertFileSrc = (path) => `${base}/file?${new URLSearchParams({ token: query.get("local") ?? "", path })}`;
}
/// What the system file picker answers: `?attach=` paths, comma-separated, or
/// whatever a check sets on `window.demoPick` first.
const demoPick = () => (window as unknown as { demoPick?: string[] }).demoPick ?? query.get("attach")?.split(",").filter(Boolean) ?? null;
/// The desktop bridge names its installation as the shells' owner, and a page
/// with Tauri mocked is taken for that bridge, so the demo names one.
const DEMO_OWNER = crypto.randomUUID();
const withOwner = (cmd: string, args: Record<string, unknown> = {}) =>
  cmd.startsWith("terminal_") ? { ...args, owner: args.owner ?? DEMO_OWNER } : args;

mockIPC(
  async (cmd, args) => {
    const a = (args ?? {}) as Record<string, unknown>;
    const browser = fakeBrowser(cmd, a);
    if (browser.handled) return browser.value;
    switch (cmd) {
      case "list_servers":
        return remotes.map(view);
      case "add_server": {
        const url = String(a.url).replace(/^(?!ws:\/\/)/, "ws://");
        const wake = typeof a.wake === "string" && a.wake.trim() ? a.wake.trim() : null;
        return addRemote(url, String(a.token), (a.name as string) ?? new URL(url).hostname, undefined, wake);
      }
      case "set_server_wake": {
        const remote = remotes.find((r) => r.info.id === a.id)!;
        remote.info = { ...remote.info, wake: typeof a.wake === "string" && a.wake.trim() ? a.wake.trim() : null };
        remote.wakeFailed = null;
        announce();
        return null;
      }
      case "wake_server": {
        // useSessions asks for this before a new session's uploads and agent options.
        const remote = remotes.find((r) => r.info.id === a.server);
        console.info("[demo] wake_server", remote?.info.status);
        if (remote) await wakeIfAsleep(remote);
        return null;
      }
      // The demo's servers share this Mac's disk, so the file's own path stands
      // in for the server's copy. A stopped server refuses, as Rust's would.
      case "upload_attachment": {
        const remote = remotes.find((r) => r.info.id === a.server)!;
        console.info("[demo] upload_attachment", remote.info.status);
        if (remote.info.status !== "connected") throw `${remote.info.name} is not connected`;
        return String(a.path);
      }
      case "remove_server":
        remotes.splice(remotes.findIndex((r) => r.info.id === a.id), 1);
        announce();
        return null;
      case "rename_server": {
        const remote = remotes.find((r) => r.info.id === a.id)!;
        const name = String(a.name).trim();
        remote.info = { ...remote.info, name: name || new URL(remote.info.url).hostname, named: !!name };
        announce();
        return null;
      }
      case "set_server_on": {
        const remote = remotes.find((r) => r.info.id === a.id)!;
        remote.info = { ...remote.info, on: !!a.on };
        remote.conn.setOn(!!a.on);
        announce();
        return null;
      }
      // SSH needs the Mac's own `ssh`, which a browser page cannot run.
      case "add_ssh_server":
        throw { message: "SSH is not available in the browser demo. Use an address and token.", fix: null };
      case "trust_host_key":
      case "run_server_login":
      case "run_gh_login":
        throw "SSH is not available in the browser demo.";
      case "reconnect_servers":
        for (const r of remotes) r.conn.reconnect();
        return null;
      // Updates are faked here: a real `update_server` would run `carbon update`
      // beside the demo's own servers. A check always finds a release.
      case "set_server_beta":
      case "check_server_update":
      case "ignore_server_update":
      case "update_server":
      case "restart_server_now": {
        const remote = remotes.find((r) => r.info.id === (a.id ?? a.server))!;
        const latest = remote.info.beta ? "0.12.0-beta.1" : "0.11.0";
        const next: Partial<ServerInfo> = {
          set_server_beta: { beta: !!a.beta },
          check_server_update: { latest },
          ignore_server_update: { latest: null },
          update_server: { latest: null, restarting: true },
          restart_server_now: { restarting: false },
        }[cmd];
        remote.info = { ...remote.info, ...next };
        announce();
        return cmd === "check_server_update" ? latest : cmd === "update_server" ? "restarting" : null;
      }
      case "plugin:dialog|open":
        return demoPick();
      case "paste_attachments":
        return [];
      case "servers_behind":
        return remotes.filter((r) => r.info.latest && (r.info.beta || !a.beta)).map((r) => r.info.id);
      case "server_invoke": {
        if (a.server === "local") return local.call(String(a.cmd), withOwner(String(a.cmd), a.args as Record<string, unknown>));
        const remote = remotes.find((r) => r.info.id === a.server);
        if (!remote) throw `no server named ${a.server}`;
        const args = a.args as Record<string, unknown>;
        if (a.cmd === "send_msg" || a.cmd === "agent_options") console.info(`[demo] ${a.cmd}`, remote.info.status);
        if (a.cmd === "send_msg" && args?.isNewSession === true) await wakeIfAsleep(remote);
        return remote.conn.call(String(a.cmd), a.args);
      }
      default:
        return local.call(cmd, withOwner(cmd, a));
    }
  },
  { shouldMockEvents: true },
);

// After the mock: the app's modules reach for Tauri as they load.
const { default: App } = await import("@/App");
ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
