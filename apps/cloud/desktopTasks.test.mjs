import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import test from "node:test";
import { desktopFixture, prepareTasks } from "./fixture-desktop.mjs";
import { local } from "./local.mjs";
import { privateWorker } from "./splitWorker.mjs";
import { secret } from "./store.mjs";

test("a desktop session dispatches private work, recovers receipts and loses access on revocation",
  { skip: !process.env.CARBON_TEST_PG_SOCKET }, async t => {
    let code, session, worker;
    const f = await desktopFixture({ mail: data => { code = data.code; } });
    const driver = await local();
    t.after(async () => {
      try { await (worker ?? driver).close(); }
      finally { await f.close(); }
    });
    async function post(path, body, status = 200, bearer = session) {
      const response = await fetch(f.url + "/" + path, { method: "POST", body: JSON.stringify(body),
        headers: { Origin: "tauri://localhost", "Content-Type": "application/json", ...(bearer && { Authorization: "Bearer " + bearer }) } });
      const result = await response.json();
      assert.equal(response.status, status, `${path}: ${response.status} ${result.message ?? ""}`);
      if (path === "api/auth/sign-in/email") session = response.headers.get("set-auth-token");
      return result;
    }
    const login = { email: "worker@example.test", password: secret() };
    await post("onboarding/start", { email: login.email });
    await post("onboarding/finish", { ...login, name: "Sam", code });
    await post("api/auth/sign-in/email", login);
    const { id: workspace } = await post("onboarding/workspace", { name: "Studio" });
    async function confirm(action, plan) {
      const { url } = await post(action, { workspace, plan });
      const res = await fetch(url, { redirect: "manual" });
      assert.equal(res.status, 303);
      assert.equal((await fetch(res.headers.get("location"), { method: "POST" })).status, 200);
    }
    await confirm("checkout", "plus");
    await prepareTasks(f);
    const overview = await post("overview", {});
    assert(overview.privateTasks && !overview.compute);
    const project = overview.workspaces[0].projects[0].id;
    const scope = { workspace, project };
    const consent = { model: overview.versions.anthropic, github: null, weight: 1, setup: 0, copy: null, branch: "" };
    const task = { ...scope, size: "small", consent, requestId: randomUUID(), prompt: "Inspect the sandbox" };
    const receipt = requestId => post("desktop/receipt", { ...scope, requestId });
    await post("desktop/create", task, 401, "");
    await post("desktop/create", { ...task, project: randomUUID() }, 403);
    await post("desktop/create", { ...task, size: "xxlarge" }, 403);
    await post("desktop/create", { ...task, audience: "workspace" }, 400);
    await post("desktop/create", { ...task, consent: { ...consent, model: "changed" } }, 409);
    const queued = await post("desktop/create", task, 202);
    assert.equal(queued.state, "queued");
    assert.equal((await receipt(task.requestId)).workerOnline, false);
    assert.deepEqual(await post("desktop/create", task, 202), queued);
    await post("desktop/create", { ...task, prompt: "Other work" }, 409);
    assert.equal((await post("overview", {})).workspaces[0].reserved, 0);
    assert.equal((await f.store.all("SELECT * FROM api_keys")).length, 0);
    worker = await privateWorker({ ...f.workerConfig, manual: true }, driver);
    await worker.drain();
    const created = await receipt(task.requestId);
    assert.equal(created.state, "succeeded", JSON.stringify(created));
    assert.deepEqual(await post("desktop/create", task), created);
    const id = created.taskId;
    const read = () => post("desktop/read", { ...scope, id });
    assert.equal((await read()).messages[0]?.text, task.prompt);
    async function conversation(count) {
      for (let i = 0; i < 30; i++) {
        await worker.maintain();
        const chat = await read();
        if (!chat.working && chat.messages.filter(m => m.role === "assistant").length === count) return chat.messages;
        await wait(100);
      }
      assert.fail("Guest transcript did not arrive");
    }
    assert.equal((await conversation(1))[0].text, task.prompt);
    const reply = { ...task, id, requestId: randomUUID(), prompt: "Summarize the result", delivery: "queue" };
    await post("desktop/reply", reply, 202);
    assert.equal((await receipt(reply.requestId)).workerOnline, true);
    const guestChat = driver.chat;
    let atAcceptance;
    driver.chat = async (machine, prompt, ...args) => {
      if (prompt) {
        const sent = await guestChat(machine, prompt, ...args);
        return { ...sent, messages: sent.messages.slice(0, 3), working: true };
      }
      atAcceptance = await read();
      for (let i = 0; i < 30; i++) {
        const chat = await guestChat(machine);
        if (chat.messages.filter(m => m.role === "assistant").length === 2) return chat;
        await wait(100);
      }
      assert.fail("Guest reply did not arrive");
    };
    await worker.drain();
    driver.chat = guestChat;
    assert.equal((await receipt(reply.requestId)).taskId, id);
    assert(atAcceptance.messages.at(-1).text.includes(reply.prompt));
    const delivered = await read();
    assert.equal(delivered.messages.filter(m => m.text.includes(reply.prompt)).length, 1);
    assert.equal(delivered.messages.filter(m => m.role === "assistant").length, 2);
    assert.equal((await post("desktop/reply", reply)).state, "succeeded");
    const messages = await conversation(2);
    assert.equal(messages.filter(m => m.text.includes(reply.prompt)).length, 1);
    assert.equal((await f.store.all("SELECT id FROM usage")).length, 1);
    const chat = await f.store.one("SELECT payload FROM split_chats WHERE machine=?", id);
    assert(!chat.payload.includes(task.prompt));
    await post("desktop/read", { ...scope, id, project: randomUUID() }, 403);
    const owner = session;
    const second = { email: "other@example.test", password: secret() };
    await post("onboarding/start", { email: second.email }, 200, "");
    await post("onboarding/finish", { ...second, name: "Alex", code }, 200, "");
    await post("api/auth/sign-in/email", second, 200, "");
    const member = (await post("overview", {})).user.id;
    await f.store.run(`INSERT INTO members(workspace,"user") VALUES(?,?)`, workspace, member);
    await f.store.run("UPDATE projects SET audience='workspace' WHERE id=?", project);
    await post("desktop/read", { ...scope, id }, 403);
    await post("desktop/receipt", { ...scope, requestId: task.requestId }, 404);
    await f.store.run("UPDATE projects SET audience='private' WHERE id=?", project);
    session = owner;
    await post("desktop/reply", { ...reply, requestId: randomUUID(), size: "large", consent: { ...consent, weight: 4 } }, 403);
    const pending = async () => {
      const requestId = randomUUID();
      await post("desktop/reply", { ...reply, requestId, delivery: "steer" }, 202);
      return requestId;
    };
    const changed = await pending();
    await f.store.run("UPDATE project_details SET branch='other' WHERE project=?", project);
    await worker.drain();
    assert.equal((await receipt(changed)).status, 409);
    await f.store.run("UPDATE project_details SET branch='' WHERE project=?", project);
    const revoked = await pending();
    await post("api/auth/sign-out", {});
    await worker.drain();
    await post("api/auth/sign-in/email", login, 200, "");
    assert.equal((await receipt(revoked)).status, 403);
    assert.deepEqual(await receipt(task.requestId), created);
    await pending();
    await confirm("portal");
    await worker.drain();
    await post("desktop/read", { ...scope, id }, 402);
    await post("desktop/create", { ...task, requestId: randomUUID() }, 402);
    assert.equal((await worker.stats()).queue.failed, 3);
    assert.equal((await f.store.all("SELECT * FROM api_writes WHERE accepted=1")).length, 2);
  });
