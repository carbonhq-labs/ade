import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { service } from "./service.mjs";
import { hash, now, secret } from "./store.mjs";

const encode = text => Buffer.from(text).toString("base64");
const upload = (text = "Private findings", name = "report.md") => ({ name, content: encode(text), requestId: randomUUID() });
const ref = ({ id, revision, version }) => ({ id, revision, version });

async function setup(t, mode = {}) {
  const dir = await mkdtemp(join(tmpdir(), "cloud-artifacts-"));
  let app, workspace, databaseUrl, drop;
  t.after(async () => {
    try { await app?.close(); }
    finally { await drop?.(); await rm(dir, { recursive: true, force: true }); }
  });
  const host = process.env.CARBON_TEST_PG_SOCKET;
  if (host) {
    assert(host.startsWith("/"));
    const admin = new pg.Client({ host, database: "postgres" });
    await admin.connect();
    const db = "files_" + randomUUID().replaceAll("-", "");
    await admin.query("CREATE DATABASE " + db);
    databaseUrl = "postgres:///" + db + "?host=" + encodeURIComponent(host);
    drop = async () => {
      try { await admin.query("DROP DATABASE " + db); }
      finally { await admin.end(); }
    };
  }
  const f = { starts: 0, captures: 0, bytes: Buffer.from([0, 255, 3, 87]), store: () => app.store };
  const driver = {
    setup: true, disabled: mode.preview, simulated: mode.demo,
    async start(m, repo, deadline, key, save) {
      f.starts++;
      await save("bx_" + randomUUID());
      const session = m.session ?? randomUUID();
      await m.beforeInitialSend?.(session);
      return session;
    },
    async stop() {},
    async captureArtifact(m, path) {
      f.captures++;
      assert.equal(path, "dist/sample.bin");
      return f.bytes;
    },
  };
  const options = { driver, databaseUrl, file: join(dir, "artifacts.db"), authSecret: secret(), polar: {},
    url: "http://127.0.0.1:4719", origins: ["tauri://localhost"], previewCode: mode.preview ? secret() : undefined };
  async function restart() {
    await app?.close();
    app = await service(options);
    if (mode.preview && databaseUrl) {
      const server = createServer(async (req, res) => {
        const worker = await service({ ...options, stateless: true });
        try { await worker.handle(req, res); }
        finally { await worker.close(); }
      });
      const close = app.close;
      app = { ...app, server, close: async () => {
        await new Promise(resolve => server.close(resolve));
        await close();
      } };
    }
    app.server.listen(0, "127.0.0.1");
    await once(app.server, "listening");
  }
  await restart();
  function client() {
    let token;
    return async (action, data = {}, status = 200) => {
      const response = await fetch(`http://127.0.0.1:${app.server.address().port}/${action}`, {
        method: "POST", body: JSON.stringify({ workspace, ...data }), headers: { origin: "tauri://localhost",
          "content-type": "application/json", ...(token && { authorization: "Bearer " + token }),
          ...(mode.preview && { "x-carbon-preview": options.previewCode }) },
      });
      const body = await response.json();
      assert.equal(response.status, status, `${action}: ${response.status} ${body.message ?? ""}`);
      if (action.startsWith("artifact")) assert.equal(response.headers.get("cache-control"), "no-store");
      token ??= response.headers.get("set-auth-token");
      return body;
    };
  }
  async function signup(name) {
    const call = client();
    const { user } = await call("api/auth/sign-up/email", { name, email: name + "@example.test", password: secret() });
    return Object.assign(call, { id: user.id });
  }
  const owner = await signup("owner"), member = await signup("member");
  workspace = (await owner("workspace", { name: "Studio" })).id;
  await app.store.run("UPDATE workspaces SET plan='plus', period=?, expires=?", now(), now() + 86400);
  await member("join", await owner("invite"));
  const { id: project } = await owner("project", { name: "Team", audience: "workspace" });
  const launch = async (kind, user = owner) => (await user("create", {
    kind, project, audience: "workspace", size: "small", name: "Build a report",
  })).id;
  return Object.assign(f, { owner, member, workspace, project, launch, restart, client });
}

test("private files and immutable versions survive restart, sharing, revocation and restore", async t => {
  const f = await setup(t);
  const { owner, member } = f;
  const body = upload();
  const [a, duplicate] = await Promise.all([owner("artifactCreate", body), owner("artifactCreate", body)]);
  assert.deepEqual(a, duplicate);
  assert.equal(a.shared, false);
  assert.equal(a.version, 1);
  assert.equal(a.creator, owner.id);
  assert.equal(a.size, Buffer.byteLength("Private findings"));
  assert.equal(a.sha256, hash("Private findings"));
  assert.deepEqual((await owner("artifactList")).items, [a]);
  assert.deepEqual((await member("artifactList")).items, []);
  assert.equal((await member("artifactList")).used, null);
  for (const action of ["artifactRead", "artifactHistory", "artifactDelete", "artifactShare"]) {
    await member(action, ref(a), 404);
  }
  await owner("artifactCreate", { ...body, content: encode("different") }, 409);
  for (const table of ["artifacts", "artifact_versions", "artifact_requests"]) {
    const rows = JSON.stringify(await f.store().all("SELECT * FROM " + table));
    for (const value of [body.name, body.content, "Private findings"]) assert(!rows.includes(value));
  }
  await f.restart();
  const shared = await owner("artifactShare", { ...ref(a), shared: true });
  assert.equal(shared.version, 1);
  assert.equal(shared.revision, 2);
  assert.deepEqual((await member("artifactList")).items, [shared]);
  assert.equal((await member("artifactRead", ref(a))).content, body.content);
  for (const action of ["artifactRestore", "artifactReplace", "artifactShare", "artifactDelete"]) {
    await member(action, ref(shared), 403);
  }
  await owner("artifactReplace", { ...ref(a), content: encode("stale") }, 409);
  const replaced = await owner("artifactReplace", { ...ref(shared), content: encode("New draft") });
  assert.equal(replaced.version, 2);
  assert.equal((await member("artifactRead", ref(replaced))).content, encode("New draft"));
  assert.equal((await member("artifactRead", ref(a))).content, body.content);
  const restored = await owner("artifactRestore", { ...ref(replaced), version: 1 });
  assert.equal(restored.version, 3);
  assert.equal(restored.sha256, a.sha256);
  const history = await member("artifactHistory", { id: a.id });
  assert.deepEqual(history.versions.map(v => v.version), [3, 2, 1]);
  assert(!history.versions.some(v => v.content));
  const privateAgain = await owner("artifactShare", { ...ref(restored), shared: false });
  await member("artifactHistory", ref(a), 404);
  await member("artifactRead", ref(a), 404);
  await member("artifactRead", ref(restored), 404);
  await owner("artifactDelete", ref(shared), 409);
  await owner("artifactDelete", ref(privateAgain));
  assert.equal((await owner("artifactList")).used, 0);
  await owner("artifactCreate", body, 404);
  assert.equal((await f.store().all("SELECT * FROM artifact_versions")).length, 0);
  assert.equal(f.starts, 0);
});

test("task and Atom files require both grants, even with a known id or earlier version", async t => {
  const f = await setup(t);
  const { owner, member, project } = f;
  const other = (await owner("project", { name: "Other" })).id;
  for (const kind of ["task", "atom"]) {
    const machine = await f.launch(kind);
    await member("artifactCreate", { ...upload(), machine }, 403);
    await owner("artifactCreate", { ...upload(), machine, project: other }, 403);
    await member("artifactCapture", { machine, path: "dist/sample.bin" }, 403);
    const file = await owner("artifactCapture", { machine, path: "dist/sample.bin" });
    assert.equal(file.content, f.bytes.toString("base64"));
    assert.equal(file.name, "sample.bin");
    assert.equal(file.sha256, hash(f.bytes));
    const a = await owner("artifactCreate", { ...file, machine, requestId: randomUUID() });
    assert.equal(a.project, project);
    assert.equal(a.machine, machine);
    const shared = await owner("artifactShare", { ...ref(a), shared: true });
    await owner("stop", { id: machine });
    await owner("artifactCapture", { machine, path: "dist/sample.bin" }, 409);
    await f.restart();
    assert.deepEqual((await member("artifactList", { machine })).items, [shared]);
    assert.equal((await member("artifactRead", ref(a))).content, file.content);
    for (const id of [project, machine]) {
      await owner("share", { id, audience: "private", users: [] });
      assert.deepEqual((await member("artifactList")).items, []);
      await member("artifactList", { machine }, 403);
      await member("artifactHistory", ref(shared), 404);
      await member("artifactRead", ref(shared), 404);
      await owner("share", { id, audience: "specific", users: [member.id] });
      assert.deepEqual((await member("artifactList", { project })).items, [shared]);
    }
    await owner("delete", { id: machine });
    await member("artifactRead", ref(shared), 404);
    const saved = (await owner("artifactList", { project })).items.find(item => item.id === a.id);
    assert.equal(saved.machine, null);
    assert.equal(saved.shared, false);
    assert.equal(saved.revision, shared.revision + 1);
    await owner("artifactShare", { ...ref(shared), shared: true }, 409);
    assert.equal((await owner("artifactRead", ref(saved))).content, file.content);
  }
  assert.equal(f.starts, 2);
  assert.equal(f.captures, 2);
});

test("access loss by an author resets sharing and cross-workspace or expired access fails closed", async t => {
  const f = await setup(t);
  const { owner, member, project } = f;
  const other = (await owner("workspace", { name: "Other" })).id;
  await f.store().run("UPDATE workspaces SET plan='plus',period=?,expires=? WHERE id=?", now(), now() + 3600, other);
  await owner("artifactCreate", { ...upload(), workspace: other, project }, 403);
  const a = await member("artifactCreate", { ...upload(), project });
  const shared = await member("artifactShare", { ...ref(a), shared: true });
  await f.client()("artifactRead", ref(a), 401);
  await owner("artifactRead", { ...ref(a), workspace: other }, 404);
  await owner("share", { id: project, audience: "private", users: [] });
  for (const call of [owner, member]) await call("artifactRead", ref(a), 404);
  await owner("share", { id: project, audience: "workspace", users: [] });
  await owner("artifactRead", ref(a), 404);
  await member("artifactShare", { ...ref(shared), shared: true }, 409);
  const own = (await member("artifactList")).items[0];
  await member("artifactShare", { ...ref(own), shared: true });
  await owner("remove", { member: member.id });
  await member("artifactRead", ref(a), 403);
  await member("join", await owner("invite"));
  await owner("artifactRead", ref(a), 404);
  await member("artifactRead", ref(a));
  await f.store().run("UPDATE workspaces SET expires=? WHERE id=?", now() - 1, f.workspace);
  await member("artifactRead", ref(a), 402);
  await owner("deleteWorkspace", { confirm: "Studio" });
  for (const table of ["artifacts", "artifact_versions", "artifact_requests"]) {
    assert.equal((await f.store().all("SELECT * FROM " + table)).length, 0);
  }
});

test("concurrent changes, corrupt data, bad names, credentials and oversized uploads are rejected", async t => {
  const f = await setup(t);
  const { owner } = f;
  for (const name of [".env", "a/b", "../report", "x\\y", "id_ed25519", "secret.pem", "a\u202eb", "NUL.txt", "foo:bar", " .git"]) {
    await owner("artifactCreate", upload("text", name), 400);
  }
  for (const prefix of ["Bearer ", "DB_PASSWORD=", "OPENAI_API_KEY=", "token=", "secret="]) {
    await owner("artifactCreate", upload(prefix + secret()), 400);
  }
  await owner("artifactCreate", { ...upload(), content: "YmFk==" }, 400);
  await owner("artifactCreate", upload(Buffer.alloc(8 * 1024 * 1024 + 1)), 413);
  const a = await owner("artifactCreate", upload(Buffer.alloc(600000, 0xff), "build.bin"));
  await owner("artifactReplace", { ...ref(a), content: encode("DB_PASSWORD=" + secret()) }, 400);
  const outcomes = await Promise.allSettled(["first", "second"].map(text =>
    owner("artifactReplace", { ...ref(a), content: encode(text) })));
  assert.equal(outcomes.filter(r => r.status === "fulfilled").length, 1);
  assert.match(outcomes.find(r => r.status === "rejected").reason.message, /409/);
  await f.store().run(`UPDATE artifact_versions SET content=(SELECT content FROM artifact_versions WHERE version=2) WHERE version=1`);
  await owner("artifactRead", ref(a), 409);
  assert.equal((await owner("artifactHistory", ref(a))).versions.length, 2);
});

test("quota includes history, deleting frees space and old revisions cannot overwrite new bytes", async t => {
  const f = await setup(t);
  const { owner } = f;
  let a = await owner("artifactCreate", upload("1"));
  for (let i = 2; i <= 20; i++) a = await owner("artifactReplace", { ...ref(a), content: encode("2") });
  await owner("artifactRestore", { ...ref(a), version: 1 }, 409);
  assert.equal((await owner("artifactList")).used, 20);
  await f.store().run("UPDATE artifact_versions SET size=? WHERE version=1", 64 * 1024 * 1024 - 19);
  await owner("artifactCreate", upload(), 409);
  await owner("artifactDelete", ref(a));
  const next = await owner("artifactCreate", upload("ok"));
  assert.equal(next.revision, 1);
  assert.equal((await owner("artifactList")).used, 2);
});

test("demo and preview allow collaboration but never capture a machine file", async t => {
  for (const mode of [{ preview: true }, { demo: true }]) {
    const f = await setup(t, mode);
    const catalog = await f.owner("overview");
    assert.equal(catalog.artifacts, true);
    assert.equal(catalog.artifactCapture, false);
    await f.owner("artifactCapture", { machine: randomUUID(), path: "dist/sample.bin" }, 403);
    const a = await f.owner("artifactCreate", upload());
    await f.owner("artifactShare", { ...ref(a), shared: true });
    await f.member("artifactRead", ref(a));
    assert.equal(f.starts + f.captures, 0);
  }
});

test("a captured output cannot include project, personal or task environment values", async t => {
  const f = await setup(t);
  const values = [secret(), secret(), secret().slice(0, 7)];
  for (const [i, shared] of [true, false].entries()) {
    await f.owner("projectConfig", { project: f.project, edit: "variable", shared, name: `SETTING_${i}`, value: values[i] });
  }
  const { id } = await f.owner("create", { name: "Build", kind: "task", project: f.project,
    variables: { RUN_SETTING: values[2] }, audience: "private", size: "small" });
  for (const value of values) {
    await f.owner("artifactCapture", { machine: id, path: `dist/${value}.bin` }, 400);
    f.bytes = Buffer.from(`output: ${value}`);
    const rejection = await f.owner("artifactCapture", { machine: id, path: "dist/sample.bin" }, 400);
    assert(!JSON.stringify(rejection).includes(value));
  }
  assert.deepEqual((await f.owner("artifactList")).items, []);
});

test("only the owner can reclaim the reviewed set of orphaned files, without seeing names or bytes", async t => {
  const f = await setup(t);
  const { owner, member, project } = f;
  const file = await member("artifactCreate", { ...upload(), project });
  const personal = await member("artifactCreate", upload("personal file"));
  const retained = await owner("artifactCreate", upload("keep this"));
  const change = audience => owner("share", { id: project, audience, users: [] });
  await change("private");
  const first = (await owner("artifactList")).orphaned;
  assert.equal(first.count, 1);
  assert.equal(first.size, file.size);
  assert(!JSON.stringify(first).includes(file.name));
  assert.equal((await member("artifactList")).orphaned, undefined);
  await member("artifactPurge", { token: first.token }, 403);
  await change("workspace");
  await owner("artifactPurge", { token: first.token }, 409);
  await member("artifactRead", ref(file));
  await owner("remove", { member: member.id });
  const second = (await owner("artifactList")).orphaned;
  assert.equal(second.count, 2);
  assert.equal(second.size, file.size + personal.size);
  await owner("artifactPurge", { token: first.token }, 409);
  await owner("artifactPurge", { token: second.token });
  const current = await owner("artifactList");
  assert.deepEqual(current.items, [retained]);
  assert.equal(current.used, retained.size);
  assert.equal(current.orphaned, undefined);
  await member("join", await owner("invite"));
  await member("artifactRead", ref(personal), 404);
});

test("restoring then revoking access invalidates cleanup approval for private copies", async t => {
  const { owner, member, project } = await setup(t);
  const a = await member("artifactCreate", { ...upload(), project });
  const change = audience => owner("share", { id: project, audience, users: [] });
  await change("private");
  const { token } = (await owner("artifactList")).orphaned;
  await change("workspace");
  await member("artifactRead", ref(a));
  await change("private");
  await owner("artifactPurge", { token }, 409);
  await change("workspace");
  await member("artifactRead", ref(a));
});

test("a damaged name does not lock the library or prevent author recovery and removal", async t => {
  const { owner, member, store } = await setup(t);
  const good = await owner("artifactCreate", upload("normal"));
  const a = await owner("artifactCreate", upload("recoverable"));
  const shared = await owner("artifactShare", { ...ref(a), shared: true });
  await store().run("UPDATE artifacts SET name='damaged' WHERE id=?", a.id);
  const list = await owner("artifactList");
  assert.deepEqual(list.items.find(row => row.id === good.id), good);
  const damaged = list.items.find(row => row.id === a.id);
  assert.equal(damaged.nameUnavailable, true);
  assert.match(damaged.name, /\.bin$/);
  assert.deepEqual((await member("artifactList")).items, []);
  await member("artifactRead", ref(a), 404);
  const recovered = await owner("artifactRead", ref(a));
  assert.equal(recovered.content, encode("recoverable"));
  assert.equal(recovered.name, damaged.name);
  await owner("artifactDelete", ref(shared));
  assert.deepEqual((await owner("artifactList")).items, [good]);
});
