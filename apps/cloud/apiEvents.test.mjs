import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import pg from "pg";
import { apiEvents } from "./apiEvents.mjs";
import { Refusal } from "./plans.mjs";
import { open } from "./store.mjs";
import { taskActivity } from "./taskActivity.mjs";

async function fixture(t) {
  const host = process.env.CARBON_TEST_PG_SOCKET;
  let url, drop;
  if (host) {
    assert(host.startsWith("/"));
    const admin = new pg.Client({ host, database: "postgres" });
    await admin.connect();
    const name = "events_" + randomUUID().replaceAll("-", "");
    await admin.query("CREATE DATABASE " + name);
    url = "postgres:///" + name + "?host=" + encodeURIComponent(host);
    drop = async () => { await admin.query("DROP DATABASE " + name); await admin.end(); };
  }
  const store = open(":memory:", url);
  const api = apiEvents(store);
  const f = { store, api, polls: 0, ...taskActivity(store, {}, true) };
  const server = createServer(async (req, res) => {
    const [, user, machine] = req.url.split("/");
    try {
      f.intercept?.(res);
      await api.stream(req, res, async (...args) => {
        assert.equal(args.length, 0);
        f.polls++;
        if (f.denied) throw new Refusal(403, "Access denied.");
        return { workspace: "w", user, machine };
      });
    } catch (e) {
      res.writeHead(e.status ?? 500).end(e.message);
    }
  });
  t.after(async () => {
    await api.close();
    if (server.listening) await new Promise(resolve => server.close(resolve));
    await store.close();
    await drop?.();
  });
  await store.exec(`CREATE TABLE "user"(id TEXT PRIMARY KEY); INSERT INTO "user" VALUES('owner'),('reader');`);
  await store.initialize();
  await store.exec(`
    INSERT INTO workspaces(id,name,owner) VALUES('w','Team','owner');
    INSERT INTO members VALUES('w','owner'),('w','reader');
    INSERT INTO projects VALUES('p','w','reader','org/repo','workspace');
    INSERT INTO machines(id,workspace,creator,name,project,audience,kind,size,weight,state,created) VALUES
      ('a','w','owner','Private prompt','p','workspace','atom','small',1,'stopped',1),
      ('b','w','owner','Private prompt','p','workspace','task','small',1,'stopped',1);
  `);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  f.get = (user = "owner", machine = "a", cursor) => fetch(`http://127.0.0.1:${server.address().port}/${user}/${machine}`, {
    headers: cursor === undefined ? {} : { "Last-Event-ID": String(cursor) },
    signal: AbortSignal.timeout(10_000),
  });
  return f;
}

async function* events(response) {
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /^text\/event-stream/);
  assert.match(response.headers.get("cache-control"), /no-store/);
  let pending = "";
  for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
    const frames = (pending + chunk).split("\n\n");
    pending = frames.pop();
    for (const frame of frames) {
      if (frame.startsWith(":")) continue;
      const [, id, data] = /^id: (\d+)\nevent: activity\ndata: (.+)$/.exec(frame);
      const event = JSON.parse(data);
      assert.equal(event.id, Number(id));
      yield event;
    }
  }
  assert.equal(pending, "");
}

test("task activity pages by ID, resumes exclusively and includes live events without changing receipts", async t => {
  const f = await fixture(t);
  await f.store.atomic(async () => {
    for (let i = 0; i < 205; i++) await f.record("b", "message", { actor: "owner", created: 500 - i });
    await f.record("a", "question");
    await f.record("b", "completed", { source: "private signal", created: 1 });
  });
  const history = events(await f.get("owner", "b"));
  const expected = await f.store.all("SELECT id FROM task_events WHERE machine='b' ORDER BY id");
  for (const { id } of expected) assert.equal((await history.next()).value.id, id);
  assert(f.polls >= 3);
  await history.return();
  const resumed = events(await f.get("owner", "b", expected.at(-2).id));
  assert.deepEqual((await resumed.next()).value, {
    id: expected.at(-1).id, machine: "b", kind: "completed", actor: null, created: 1, label: "Agent finished", alert: "completed",
  });
  await f.record("b", "resumed", { actor: "reader" });
  const live = (await resumed.next()).value;
  assert.equal(live.kind, "resumed");
  assert.equal(live.actor, "reader");
  assert(live.id > expected.at(-1).id);
  await resumed.return();
  assert.equal((await f.store.one("SELECT seen FROM task_notices WHERE machine='b'")).seen, 0);
  assert.equal((await f.store.one("SELECT state FROM machines WHERE id='b'")).state, "stopped");
});

test("shared Atom activity obeys the effective audience and never includes owner-only events", async t => {
  const f = await fixture(t);
  await f.record("a", "permission");
  await f.record("a", "job_failed");
  await f.record("a", "started");
  const owner = events(await f.get());
  for (const kind of ["permission", "job_failed", "started"]) assert.equal((await owner.next()).value.kind, kind);
  await owner.return();
  const reader = events(await f.get("reader", "a", 0));
  assert.equal((await reader.next()).value.kind, "started");
  await f.store.run("UPDATE projects SET audience='private'");
  await f.record("a", "failed");
  const inaccessible = await f.get("reader");
  await f.api.close();
  assert.equal(await inaccessible.text(), "");
  assert.equal((await reader.next()).done, true);
  assert.equal((await f.store.all("SELECT * FROM task_follows WHERE member='reader'")).length, 0);
});

test("a backpressured stream waits for drain and checks access before sending the next page", async t => {
  const f = await fixture(t);
  let blocked;
  f.intercept = res => {
    blocked = res;
    const write = res.write.bind(res);
    res.write = chunk => { write(chunk); return false; };
  };
  await Promise.all(Array.from({ length: 101 }, () => f.record("a", "message")));
  const response = await f.get();
  assert.equal(f.polls, 1);
  f.denied = true;
  blocked.emit("drain");
  const received = await Array.fromAsync(events(response));
  const rows = await f.store.all("SELECT id FROM task_events ORDER BY id LIMIT 100");
  assert.deepEqual(received.map(event => event.id), rows.map(row => row.id));
  assert.equal(f.polls, 2);
});

test("comments keep an idle connection open but do not postpone its timeout", async t => {
  const f = await fixture(t);
  let clock = Date.now();
  t.mock.method(Date, "now", () => clock);
  const response = await f.get();
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  clock += 15_000;
  assert.equal((await reader.read()).value, ": keep-alive\n\n");
  clock += 105_000;
  assert.equal((await reader.read()).done, true);
});

test("invalid cursors and initial refusals fail before SSE headers; revocation ends a quiet stream", async t => {
  const f = await fixture(t);
  for (const cursor of ["", "-1", "+1", "01", "1.0", "1e2", "3,4", "2147483648"]) {
    assert.equal((await f.get("owner", "a", cursor)).status, 400);
  }
  f.denied = true;
  assert.equal((await f.get()).status, 403);
  f.denied = false;
  const response = await f.get();
  const polls = f.polls;
  f.denied = true;
  await f.record("a", "question");
  assert.equal(await response.text(), "");
  assert.equal(f.polls, polls + 1);
});

test("stream limits reject excess clients and shutdown ends active reads before server close", async t => {
  const f = await fixture(t);
  const clients = await Promise.all(Array.from({ length: 8 }, () => f.get()));
  for (const client of clients) assert.equal(client.status, 200);
  assert.equal((await f.get()).status, 429);
  const other = await f.get("reader");
  assert.equal(other.status, 200);
  await f.api.close();
  for (const client of [...clients, other]) assert.equal(await client.text(), "");
  assert.equal((await f.get()).status, 503);
});
