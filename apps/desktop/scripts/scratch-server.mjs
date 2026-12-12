// Helpers for driving the real app against a scratch `carbon-serve`, as the
// end-to-end check of Atom approvals did (#273): the whole UI in a browser
// through demo/servers.html, a server with a home of its own, real agents.
//
//   CARBON_HOME=/private/tmp/atom-e2e/home node scripts/scratch-server.mjs <verb>
//
//   project [dir]        git repo with a bare origin, attached to the server;
//                        dir defaults to <home>/../proj
//   call <cmd> [json]    one server command, printing its reply
//   atoms                each Atom's name and session id
//   url [vitePort]       demo/servers.html pointed at this server (vite 1477)
//   race <sessionId>     answers that session's open permission card from two
//                        clients at once; exactly one should answer `ok`
//
// The server must already run on that home: `carbon-serve --port <port>`.
// Every verb reads the port and token it wrote there.

import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";

const home = process.env.CARBON_HOME;
if (!home) throw new Error("set CARBON_HOME to the scratch server's home");
const token = readFileSync(join(home, "serve-token"), "utf8").trim();
const port = readFileSync(join(home, "serve-port"), "utf8").trim().split(/\s/)[0];

/// One admitted socket. Resolves once the server's `live_state` frame, sent
/// first on every connect, has arrived.
function connect() {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    const pending = new Map();
    let admitted = false;
    let next = 0;
    const client = {
      live: null,
      call: (cmd, args = {}) => new Promise((done) => {
        const id = ++next;
        pending.set(id, done);
        ws.send(JSON.stringify({ id, cmd, args }));
      }),
      close: () => ws.close(),
    };
    ws.onopen = () => ws.send(JSON.stringify({ v: 1, token }));
    ws.onerror = () => reject(new Error(`no server on port ${port}`));
    ws.onmessage = ({ data }) => {
      const frame = JSON.parse(data);
      if (!admitted) {
        if ("err" in frame) return reject(new Error(frame.err));
        admitted = true;
        return;
      }
      if (frame.event === "live_state") {
        client.live = frame.payload;
        resolve(client);
      }
      if ("id" in frame) pending.get(frame.id)?.(frame);
    };
  });
}

const unwrap = (frame) => {
  if ("err" in frame) throw new Error(typeof frame.err === "string" ? frame.err : JSON.stringify(frame.err));
  return frame.ok;
};

const [verb, ...rest] = process.argv.slice(2);
switch (verb) {
  case "project": {
    // Canonical, or the server's attach and this path name two projects.
    const dir = rest[0] ?? join(dirname(home), "proj");
    mkdirSync(dir, { recursive: true });
    const root = realpathSync(dir);
    const origin = `${root}.origin.git`;
    const git = (...args) => execFileSync("git", args, { cwd: root, stdio: "pipe" });
    execFileSync("git", ["init", "-q", "--bare", origin]);
    git("init", "-q", "-b", "main");
    git("-c", "user.name=scratch", "-c", "user.email=scratch@example.com", "commit", "-q", "--allow-empty", "-m", "init");
    git("remote", "add", "origin", origin);
    git("push", "-q", "origin", "main");
    const client = await connect();
    unwrap(await client.call("add_project", { path: root }));
    client.close();
    console.log(root);
    break;
  }
  case "call": {
    const client = await connect();
    console.log(JSON.stringify(unwrap(await client.call(rest[0], JSON.parse(rest[1] ?? "{}"))), null, 2));
    client.close();
    break;
  }
  case "atoms": {
    const client = await connect();
    const { atoms } = unwrap(await client.call("atom_list"));
    for (const atom of atoms) console.log(`${atom.name}\t${atom.sessionId}`);
    client.close();
    break;
  }
  case "url":
    console.log(`http://localhost:${rest[0] ?? 1477}/demo/servers.html?local=${token}&localUrl=ws://127.0.0.1:${port}`);
    break;
  case "race": {
    const sessionId = rest[0];
    const [a, b] = await Promise.all([connect(), connect()]);
    const ask = a.live.asks.find((e) => e.sessionId === sessionId && e.payload.type === "permission_requested");
    if (!ask) throw new Error(`no open permission card in ${sessionId}`);
    const { requestId, options } = ask.payload;
    const optionId = options.find((o) => o.kind === "once")?.id ?? options[0].id;
    const answer = { sessionId, requestId, optionId };
    const replies = await Promise.all([a.call("respond_permission", answer), b.call("respond_permission", answer)]);
    console.log(JSON.stringify(replies.map((r) => ("err" in r ? { err: r.err } : { ok: r.ok ?? null }))));
    a.close();
    b.close();
    break;
  }
  default:
    console.error("usage: scratch-server.mjs project [dir] | call <cmd> [json] | atoms | url [vitePort] | race <sessionId>");
    process.exit(1);
}
