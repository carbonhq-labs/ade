import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHmac, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, request } from "node:http";
import { dirname } from "node:path";
import test from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import pg from "pg";
import { deliveryGithub } from "./fixture-delivery-github.mjs";
import { fixturePolar } from "./fixture-polar.mjs";
import { previews } from "./previews.mjs";
import { service } from "./service.mjs";
import { now, secret } from "./store.mjs";
import { captureChanges } from "./taskChanges.mjs";

async function database(t) {
  const host = process.env.CARBON_TEST_PG_SOCKET;
  if (!host) return;
  assert(host.startsWith("/"));
  const name = "journey_" + randomUUID().replaceAll("-", "");
  const admin = new pg.Client({ host, database: "postgres" });
  await admin.connect();
  await admin.query("CREATE DATABASE " + name);
  t.after(async () => {
    try { await admin.query("DROP DATABASE " + name); }
    finally { await admin.end(); }
  });
  return `postgres:///${name}?host=${encodeURIComponent(host)}`;
}

async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server.address().port;
}

async function machine(github) {
  const guest = await github.createGuest();
  const counts = { starts: 0, resumes: 0, tests: 0 };
  let app;
  return {
    setup: true, requiresModel: true, savedSnapshots: false, counts,
    chat: guest.chat, pulse: guest.pulse, taskSignals: guest.taskSignals,
    async start(m, repo, deadline, key, save) {
      assert.equal(repo, github.repo);
      if (m.session) {
        counts.resumes++;
        assert.deepEqual(m.config.restartPorts, [3000]);
      } else counts.starts++;
      const session = await guest.start(m, null, deadline, null, save);
      app = createServer((req, res) => {
        assert(!req.headers.authorization && !req.headers.cookie);
        const label = execFileSync(process.execPath, ["-p", "require('./label.cjs')(2)"], { cwd: github.project, env: {} });
        res.end(label);
      });
      await listen(app);
      return session;
    },
    async stop(m, remove) {
      app?.close();
      await guest.stop(m, remove);
    },
    async dispose() {
      app?.close();
      await guest.close();
    },
    async previewPort(m, port) {
      assert.equal(port, 3000);
      return app.address().port;
    },
    async changes(m, sha) {
      return captureChanges(async (...args) => {
        const [bin, ...params] = args.slice(args.indexOf("--") + 1);
        const stdout = execFileSync(bin, params, {
          env: { HOME: dirname(github.project), PATH: process.env.PATH }, encoding: "utf8",
        });
        return JSON.stringify({ stdout });
      }, m.id, sha);
    },
    async testTask(m, command) {
      assert.equal(command, "node check.cjs");
      counts.tests++;
      execFileSync(process.execPath, ["check.cjs"], { cwd: github.project, env: {} });
      return true;
    },
  };
}

async function rehearsal(t, github) {
  const root = await mkdtemp("/tmp/carbon-journey-");
  const driver = await machine(github);
  const polar = fixturePolar("");
  const webhookSecret = secret();
  const config = { url: "http://127.0.0.1:4719", origins: ["tauri://localhost"], file: root + "/journey.sqlite",
    authSecret: secret(), polar: { ...polar, demo: undefined }, driver, webhookSecret, publisher: github.publisher,
    previewGateway: options => previews({ ...options, domain: "apps.example.test" }) };
  let app, url, port;
  t.after(async () => {
    try { await app?.close(); }
    finally {
      await driver.dispose();
      await rm(root, { recursive: true, force: true });
    }
  });
  config.databaseUrl = await database(t);
  async function restart() {
    await app?.close();
    app = await service(config);
    url = "http://127.0.0.1:" + await listen(app.server);
    port = await listen(app.previewServer);
  }
  await restart();
  const post = (path, body, headers) => fetch(url + "/" + path, { method: "POST", body: JSON.stringify(body),
    headers: { origin: "tauri://localhost", "content-type": "application/json", ...headers } });
  let workspace;
  async function account(name) {
    const response = await post("api/auth/sign-up/email", { name, email: name + "@example.test", password: secret() });
    assert.equal(response.status, 200);
    const token = response.headers.get("set-auth-token");
    const { user } = await response.json();
    const call = async (path, body = {}, status = 200) => {
      const r = await post(path, { workspace, ...body }, { authorization: "Bearer " + token });
      const result = await r.json();
      assert.equal(r.status, status, `${path}: ${r.status} ${result.message ?? ""}`);
      return result;
    };
    return Object.assign(call, { uid: user.id });
  }
  const owner = await account("owner"), teammate = await account("teammate");
  workspace = (await owner("workspace", { name: "Studio" })).id;
  const checkout = await owner("checkout", { plan: "plus" });
  await polar.demo({ method: "POST", url: checkout.url }, { end() {} }, async (body, headers) => {
    assert.equal((await fetch(url + "/polar", { method: "POST", body, headers })).status, 200);
  });
  await teammate("join", await owner("invite"));
  await owner("connect", { provider: "github", key: github.key });
  await owner("connect", { provider: "anthropic", key: "sk-ant-api-" + secret() });
  const { id: project } = await owner("project", { repo: github.repo });
  async function failed(head, delivery) {
    const body = { repository: { full_name: github.repo }, check_run: { head_sha: head } };
    const signature = createHmac("sha256", webhookSecret).update(JSON.stringify(body)).digest("hex");
    const response = await post("github/events", body, { "x-github-delivery": delivery, "x-hub-signature-256": "sha256=" + signature });
    assert.equal(response.status, 200);
  }
  function browse(link, cookie = "", code) {
    const { host, origin } = new URL(link.url);
    return new Promise((resolve, reject) => {
      const req = request({ hostname: "127.0.0.1", port, headers: { host, origin, cookie },
        method: code ? "POST" : "GET", path: code ? "/_carbon/redeem" : "/" }, res => {
        let text = "";
        res.on("data", chunk => { text += chunk; });
        res.on("end", () => resolve({ status: res.statusCode, text: text.trim(), cookie: res.headers["set-cookie"]?.[0].split(";")[0] }));
      });
      req.on("error", reject);
      req.end(code);
    });
  }
  async function open(who, id, link) {
    const { url } = await who("previewOpen", { id, preview: link.id });
    const result = await browse(link, "", new URL(url).hash.slice(1));
    assert.equal(result.status, 204);
    assert(result.cookie);
    return result.cookie;
  }
  return { owner, teammate, project, failed, restart, open, browse, counts: driver.counts, get app() { return app; } };
}

async function turn(who, id, answer, repair = false) {
  for (let i = 0; i < 100; i++) {
    const chat = await who("read", { id });
    if (!chat.working && chat.messages.at(-1)?.role === "assistant" && answer.test(chat.messages.at(-1).text) &&
        (!repair || Object.keys(chat.outcomes).length)) return chat;
    await wait(50);
  }
  assert.fail("The guest did not finish the expected turn: " + answer);
}

test("private delivery: issue to preview, one PR, one CI repair across restart and revocable teammate handoff", async t => {
  const github = await deliveryGithub(t);
  const { state } = github;
  const f = await rehearsal(t, github);
  const { owner, teammate, project, open, browse } = f;
  const item = await teammate("sharedWrite", { kind: "issue", title: "Show the item count", body: "Use the right plural.", assignee: owner.uid });
  const issue = await owner("sharedRead", item);
  assert.equal(issue.assignee, owner.uid);
  const name = `ISS-${issue.number}: ${issue.title}\n${issue.body}`;
  const { id } = await owner("create", { kind: "task", project, size: "small", branch: "main", name });
  const first = await turn(owner, id, /Local test passed/);
  assert(first.messages.some(message => message.text.includes(name)));
  await owner("previewCreate", { id, port: 3000 });
  const [link] = await owner("previewList", { id });
  assert.equal((await browse(link)).status, 401);
  const cookie = await open(owner, id, link);
  assert.equal((await browse(link, cookie)).text, "2 item");
  const { change, head } = await owner("deliveryDiff", { id });
  assert.deepEqual(change.files, ["label.cjs"]);
  assert.equal(head, github.baseSha);
  const approval = { id, head, title: issue.title, digest: change.digest, draft: false, auto: true, testCommand: "node check.cjs" };
  const pr = await owner("deliveryPublish", approval);
  assert.equal(pr.number, 7);
  assert.equal(pr.branch, "carbon/task-" + id);
  assert.equal(pr.checks[0].state, "failure");
  await owner("deliveryPublish", approval, 409);
  await owner("deliveryMerge", { id, head: pr.head, confirm: true }, 409);
  const delivery = randomUUID();
  await f.failed(pr.head, delivery);
  await f.failed(pr.head, delivery);
  await f.app.delivery.tick();
  const repaired = await turn(owner, id, /Fixed plural labels/, true);
  assert.equal(Object.keys(repaired.outcomes).length, 1);
  assert.equal((await f.app.store.all("SELECT id FROM github_receipts")).length, 1);
  assert.equal(state.pushes.length, 1);
  await f.restart();
  await f.failed(pr.head, randomUUID());
  await f.app.delivery.tick();
  const fixed = await owner("deliveryStatus", { id });
  assert.equal(fixed.number, pr.number);
  assert.equal(fixed.author, "delivery[bot]");
  assert.equal(fixed.login, "owner");
  assert.equal(fixed.base, "main");
  assert.equal(fixed.state, "open");
  assert.equal(fixed.rounds, 1);
  assert.equal(fixed.checks[0].state, "success");
  assert.match(fixed.activity.join(" "), /Follow-up tests passed/);
  assert.deepEqual(state.pushes, [pr.head, fixed.head]);
  assert.notEqual(pr.head, fixed.head);
  assert.deepEqual(await owner("previewList", { id }), [link]);
  assert.equal((await browse(link, cookie)).status, 401);
  assert.equal((await browse(link, await open(owner, id, link))).text, "2 items");
  state.reviews.push({ id: 41, user: { type: "User", login: "reviewer" }, author_association: "MEMBER",
    path: "label.cjs", line: 1, body: "Is the plural covered?" });
  const reply = { id, head: fixed.head, comment: 41, body: "Yes, the plural now passes CI." };
  await owner("deliveryReply", reply);
  await owner("deliveryMerge", { id, head: pr.head, confirm: true }, 409);
  await owner("deliveryMerge", { id, head: fixed.head }, 409);
  state.writable = false;
  await owner("deliveryReply", { ...reply, body: "Must not be sent" }, 403);
  assert.deepEqual(state.replies, [reply.body]);
  state.writable = true;
  const report = Buffer.from(`${fixed.head}\n${fixed.activity.join("\n")}`).toString("base64");
  const file = await owner("artifactCreate", { machine: id, name: "delivery.md", content: report, requestId: randomUUID() });
  const artifact = { id: file.id, revision: file.revision, version: file.version };
  await owner("artifactShare", { ...artifact, shared: true });
  await owner("sharedWrite", { ...issue, state: "In progress", assignee: teammate.uid,
    body: `${issue.body}\n${fixed.url}\n${fixed.head}\n${link.url}` });
  await owner("share", { id, audience: "specific", users: [teammate.uid] });
  await teammate("read", { id }, 403);
  await teammate("artifactRead", artifact, 404);
  await owner("share", { id: project, audience: "specific", users: [teammate.uid] });
  await owner("previewShare", { id, preview: link.id, shared: true });
  const handoff = await teammate("sharedRead", item);
  assert(handoff.body.includes(fixed.head));
  assert.equal(handoff.assignee, teammate.uid);
  const access = await open(teammate, id, link);
  assert.equal((await browse(link, access)).text, "2 items");
  assert.deepEqual((await teammate("overview")).connections, []);
  assert.equal((await teammate("artifactRead", artifact)).content, report);
  await teammate("deliveryReply", reply, 403);
  await teammate("send", { id, prompt: "Verify the handoff" });
  const continued = await turn(teammate, id, /Handoff verified.*2 items/);
  assert.equal(continued.session, first.session);
  assert.equal(continued.messages.filter(m => m.role === "user" && m.text.includes("[Automation run ")).length, 1);
  await teammate("sharedWrite", { ...handoff, state: "Done" });
  assert.equal((await owner("sharedRead", item)).state, "Done");
  await owner("share", { id: project, audience: "private", users: [] });
  await teammate("read", { id }, 403);
  await teammate("artifactRead", artifact, 404);
  assert.equal((await browse(link, access)).status, 403);
  await owner("remove", { member: teammate.uid });
  assert.equal((await browse(link, access)).status, 403);
  await teammate("artifactRead", artifact, 403);
  for (const route of ["read", "send", "previewOpen", "machineInspect", "deliveryPublish"]) {
    await teammate(route, { ...approval, prompt: "Verify the handoff", preview: link.id, op: "open" }, 403);
  }
  await owner("stop", { id });
  const usage = await f.app.store.all('SELECT started,"end",weight FROM usage WHERE machine=? ORDER BY id', id);
  assert.equal(usage.length, 2);
  assert(usage[0].end <= usage[1].started && usage[1].end <= now() && usage.every(row => row.weight === 1));
  assert.deepEqual(f.counts, { starts: 1, resumes: 1, tests: 1 });
  assert.equal(state.opens, 1);
  assert.equal(state.pushes.length, 2);
  assert.equal(state.merges, 0);
});
