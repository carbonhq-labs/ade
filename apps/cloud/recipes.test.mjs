import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { connections } from "./connections.mjs";
import { recipes, recipeSchema } from "./recipes.mjs";
import { now, open, secret } from "./store.mjs";

const primary = { repo: "org/app", lazy: false, branch: "release/v1" };
const lazy = { repo: "org/tools", lazy: true, branch: "" };
const repoFile = { ...primary, fromFile: true };
const command = { name: "Build client", command: "pnpm build", timeout: 21600 };
const service = { name: "Web dev", command: "pnpm dev", port: 8080, timeout: 1 };

async function setup(t) {
  const host = process.env.CARBON_TEST_PG_SOCKET;
  let url, drop;
  if (host) {
    assert(host.startsWith("/"));
    const admin = new pg.Client({ host, database: "postgres" });
    await admin.connect();
    const name = "recipes_" + randomUUID().replaceAll("-", "");
    await admin.query("CREATE DATABASE " + name);
    url = "postgres:///" + name + "?host=" + encodeURIComponent(host);
    drop = async () => { await admin.query("DROP DATABASE " + name); await admin.end(); };
  }
  const store = open(":memory:", url);
  t.after(async () => { await store.close(); await drop?.(); });
  await store.exec(`CREATE TABLE "user"(id TEXT PRIMARY KEY);
    INSERT INTO "user" VALUES('owner'),('creator'),('reader');`);
  await store.initialize();
  await store.exec(recipeSchema);
  const w = await store.create("Workspace", "owner");
  await store.run("UPDATE workspaces SET plan='plus',expires=?", now() + 86400);
  await store.run("INSERT INTO members VALUES(?,'creator'),(?,'reader')", w.id, w.id);
  await store.run("INSERT INTO projects VALUES('app',?,'creator','org/app','workspace')", w.id);
  const p = await store.one("SELECT * FROM projects WHERE id='app'");
  const key = secret();
  const models = await connections(store, key);
  const tokens = { creator: secret(), reader: secret() };
  for (const [uid, token] of Object.entries(tokens)) await models.save(uid, "github", token);
  const f = {
    at: now(), requests: [], head: "a".repeat(40), sha: "b".repeat(40),
    file: { format_version: 1, scripts: { initialize: "pnpm install" }, commands: [command], startup: [service] },
  };
  t.mock.method(Date, "now", () => f.at * 1000);
  async function github(url, options) {
    const user = Object.keys(tokens).find(uid => options.headers.authorization === "Bearer " + tokens[uid]);
    f.requests.push({ url, user, redirect: options.redirect });
    if (f.respond) return f.respond(url);
    if (url.includes("/branches/")) return Response.json({ name: decodeURIComponent(url.split("/branches/")[1]), commit: { sha: f.head } });
    if (url.includes("/contents/")) {
      if (f.onFile) await f.onFile();
      return Response.json({ type: "file", sha: f.sha, encoding: "base64", content: Buffer.from(JSON.stringify(f.file)).toString("base64") });
    }
    return Response.json({ default_branch: "main" });
  }
  const api = recipes(store, models, key, github);
  const call = (data = {}, uid = "creator") => api.dispatch(w, uid, { workspace: w.id, project: p.id, ...data });
  const save = (repositories, expected = 0, snapshots = false) => call({ edit: "save", expected, repositories, snapshots });
  return { store, w, p, f, call, save, api, models };
}

test("setup inherits the existing branch, preserves settings, and rolls back by appending an encrypted version", async t => {
  const { store, p, api, call, save, f } = await setup(t);
  await store.run("INSERT INTO project_details VALUES('app','App','trunk','small','instructions',0,?)", now());
  const initial = await api.current(p);
  assert.deepEqual(initial, { version: 0, snapshots: false, repositories: [{
    ...primary, branch: "trunk", scripts: { initialize: "", refresh: "" },
    timeouts: { initialize: 600, refresh: 600 }, startup: [], commands: [],
  }] });
  assert.equal((await api.current({ ...p, branch: "other" })).repositories[0].branch, "other");
  assert.deepEqual(await call(), { ...initial, history: [] });
  const saved = await save([{ ...primary, scripts: { initialize: "private setup" }, timeouts: { initialize: 3600, refresh: 60 },
    startup: [service], commands: [command] }, lazy], 0, true);
  assert.equal(saved.version, 1);
  assert.deepEqual(await call({}, "reader"), saved);
  const row = await store.one("SELECT * FROM project_recipes WHERE project='app' AND version=1");
  assert.doesNotMatch(row.data, /private setup|org\/tools|pnpm dev/);
  const writes = await Promise.allSettled([save([{ ...primary, branch: "" }], 1), save([{ ...primary, branch: "" }], 1)]);
  assert.deepEqual(writes.map(r => r.reason?.status ?? r.value.version).sort(), [2, 409]);
  assert.equal((await store.one("SELECT branch FROM project_details")).branch, null);
  const rolled = await call({ edit: "rollback", expected: 2, version: 1 });
  assert.equal(rolled.version, 3);
  assert.equal(rolled.snapshots, true);
  assert.deepEqual(rolled.repositories, saved.repositories);
  assert.deepEqual(rolled.history.map(v => [v.version, v.source]), [[3, "rollback 1"], [2, "save"], [1, "save"]]);
  assert.deepEqual(await store.one("SELECT * FROM project_recipes WHERE project='app' AND version=1"), row);
  const details = await store.one("SELECT * FROM project_details");
  assert.equal(details.branch, primary.branch);
  assert.equal(details.instructions, "instructions");
  assert.equal(details.size, "small");
  assert.equal(details.name, "App");
  await assert.rejects(call({ edit: "rollback", version: 3, expected: 3 }), { status: 400 });
  await assert.rejects(save([repoFile], 2), { status: 409 });
  f.at += 3600;
  await api.tick();
  assert.equal(f.requests.length, 0);
  await store.run("UPDATE project_recipes SET data=? WHERE version=3", row.data);
  await assert.rejects(api.current(p));
});

test("validates repository identity, branches, entry names, lengths, ports and timeouts before saving", async t => {
  const { call, save, store, f } = await setup(t);
  const bad = [
    [], [lazy, primary], [{ ...primary, lazy: true }], [primary, { ...lazy, repo: "ORG/App" }],
    [primary, { ...lazy, repo: "" }], [primary, { ...lazy, repo: "https://other/org/app" }],
    [primary, ...Array.from({ length: 8 }, (_, i) => ({ ...lazy, repo: "org/tool" + i }))],
    ...["HEAD", "x..y", "-branch", "a//b", ".bad", "a/.b", "ref.lock/a", "x/", "x.", "a?ref=bad", "a\nb"]
      .map(branch => [{ ...repoFile, branch }]),
    ...[
      { fromFile: 1 }, { lazy: "true" }, { scripts: { initialize: "a\0b" } }, { scripts: { initialize: "x".repeat(65537) } },
      { timeouts: { initialize: 59 } }, { timeouts: { refresh: 3601 } }, { startup: [{ ...service, port: 65536 }] },
      { startup: [{ ...service, timeout: 0 }] }, { startup: [{ ...service, timeout: 3601 }] },
      { commands: [{ ...command, port: 8080 }] }, { commands: [{ ...command, command: " " }] },
      { commands: [{ ...command, timeout: 59 }] }, { commands: [{ ...command, timeout: 21601 }] },
      { commands: [{ ...command, timeout: 61.5 }] }, { commands: [command, { ...command, name: "build client" }] },
      { commands: [{ ...command, command: "é".repeat(4096) + "x" }] },
      { startup: Array.from({ length: 6 }, (_, i) => ({ ...service, name: "Test " + i, command: "x".repeat(63000) })) },
    ].map(change => [{ ...primary, ...change }]),
  ];
  for (const list of bad) await assert.rejects(save(list), { status: 400 });
  assert.equal((await call()).version, 0);
  await store.run("UPDATE projects SET repo='' WHERE id='app'");
  await assert.rejects(save([primary]), { status: 400 });
  const folder = { repo: "", lazy: false, branch: "" };
  await assert.rejects(save([{ ...folder, fromFile: true }]), { status: 400 });
  const saved = await save([folder, { ...lazy, commands: [{ ...command, command: "é".repeat(4096) }] }]);
  assert.equal(saved.repositories[0].repo, "");
  assert.equal(Buffer.byteLength(saved.repositories[1].commands[0].command), 8192);
  assert.equal(f.requests.length, 0);
});

test("only paid project members can read, only the creator can edit, and archived projects do not sync", async t => {
  const { store, api, p, call, save, f } = await setup(t);
  await save([repoFile]);
  f.requests.length = 0;
  for (const edit of ["save", "rollback", "sync"]) await assert.rejects(call({ edit, expected: 1 }, "owner"), { status: 403 });
  await store.run("UPDATE projects SET audience='private'");
  await assert.rejects(call({}, "reader"), { status: 403 });
  await assert.rejects(api.heads(p, "reader", [primary]), { status: 403 });
  await store.run("UPDATE project_details SET archived=1");
  await assert.rejects(call(), { status: 409 });
  f.at += 3600;
  await api.tick();
  await store.run("UPDATE project_details SET archived=0");
  await store.run("UPDATE workspaces SET expires=0");
  await assert.rejects(call({ edit: "sync", expected: 1 }), { status: 402 });
  f.at += 3600;
  await api.tick();
  assert.equal(f.requests.length, 0);
});

test("heads uses the caller's GitHub connection, exact branches, and the repository default for blank branches", async t => {
  const { api, p, models, f } = await setup(t);
  const heads = await api.heads(p, "reader", [primary, lazy, { repo: "" }]);
  assert.deepEqual(heads, { "org/app": f.head, "org/tools": f.head });
  assert.deepEqual(f.requests.map(r => r.url).sort(), [
    "https://api.github.com/repos/org/app/branches/release%2Fv1",
    "https://api.github.com/repos/org/tools",
    "https://api.github.com/repos/org/tools/branches/main",
  ]);
  assert(f.requests.every(r => r.user === "reader" && r.redirect === "error"));
  await assert.rejects(api.heads(p, "reader", [{ ...primary, repo: "org/../other" }]), { status: 400 });
  await models.remove("reader", "github");
  await assert.rejects(api.heads(p, "reader", [primary]), { status: 409 });
  assert.equal(f.requests.length, 3);
});

test("repo-owned setup pins the configured branch, synchronizes hourly, and leaves prior versions intact", async t => {
  const { call, save, store, api, f } = await setup(t);
  const first = await save([{ ...repoFile, sha: "forged", scripts: { initialize: "ignored" } }, lazy]);
  assert.equal(first.repositories[0].sha, f.sha);
  assert.equal(first.repositories[0].scripts.initialize, f.file.scripts.initialize);
  assert.deepEqual(first.repositories[0].commands, [command]);
  assert.deepEqual(first.repositories[0].startup, [service]);
  assert.deepEqual(f.requests.map(r => r.url), [
    "https://api.github.com/repos/org/app/branches/release%2Fv1",
    "https://api.github.com/repos/org/app/contents/.carbon/setup.json?ref=" + f.head,
  ]);
  assert(f.requests.every(r => r.user === "creator"));
  f.head = "c".repeat(40);
  f.at += 3599;
  await api.tick();
  assert.equal(f.requests.length, 2);
  f.at++;
  await Promise.all([api.tick(), api.tick()]);
  assert.equal(f.requests.length, 4);
  assert.equal((await call()).version, 1);
  f.file = { scripts: { refresh: "pnpm install --frozen-lockfile" } };
  f.sha = "d".repeat(40);
  f.at += 3600;
  await api.tick();
  const changed = await call();
  assert.equal(changed.version, 2);
  assert.equal(changed.history[0].source, "sync");
  assert.equal(changed.repositories[0].scripts.initialize, "");
  assert.equal(changed.repositories[0].scripts.refresh, f.file.scripts.refresh);
  assert.deepEqual(changed.repositories[0].commands, []);
  const restored = await call({ edit: "rollback", expected: 2, version: 1 });
  assert.deepEqual(restored.repositories, first.repositories);
  f.at += 3600;
  await api.tick();
  assert.equal((await call()).version, 3);
  assert.equal((await call({ edit: "sync", expected: 3 })).version, 4);
  await store.run("DELETE FROM projects WHERE id='app'");
  assert.deepEqual(await store.all("SELECT * FROM recipe_sync"), []);
  assert.deepEqual(await store.all("SELECT * FROM project_recipes"), []);
});

test("invalid files and GitHub failures cannot replace a working setup or expose upstream errors", async t => {
  const { save, api, call, f } = await setup(t);
  const initial = await save([repoFile]);
  const sync = () => call({ edit: "sync", expected: 1 });
  for (const file of [{ format_version: 2 }, { repo: "org/other" }, { branch: "task" }, { snapshots: true }, { url: "https://other" },
    { commands: [{ ...command, timeout: 36000 }] }, { scripts: { initialize: null } }, null]) {
    f.file = file;
    await assert.rejects(sync(), { status: 400 });
  }
  f.respond = () => new Response("private content", { status: 403 });
  await assert.rejects(sync(), e => e.status === 409 && !e.message.includes("private content"));
  f.respond = () => { throw new Error("token"); };
  await assert.rejects(sync(), e => e.status === 502 && !e.message.includes("token"));
  f.at += 3600;
  await api.tick();
  assert.deepEqual(await call(), initial);
});

test("a concurrent save or a membership revocation wins over an in-flight GitHub request", async t => {
  const { save, store, f, call } = await setup(t);
  f.onFile = () => save([primary]);
  await assert.rejects(save([repoFile]), { status: 409 });
  assert.equal((await call()).version, 1);
  f.onFile = () => store.run(`DELETE FROM members WHERE "user"='creator'`);
  await assert.rejects(save([repoFile], 1), { status: 403 });
  assert.equal((await call({}, "reader")).version, 1);
});
