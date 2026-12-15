import assert from "node:assert/strict";
import { test } from "node:test";
import { betterAuth } from "better-auth";
import { now, Refusal } from "./plans.mjs";
import { migrateCore } from "./service.mjs";
import { signInConfig } from "./splitDeployment.mjs";
import { onboarding, onboardingSchema } from "./splitOnboarding.mjs";
import { open, secret } from "./store.mjs";

const refused = status => error => error instanceof Refusal && error.status === status;
const email = "owner@example.test";

async function fixture(t) {
  const store = open(":memory:");
  t.after(() => store.close());
  const mailbox = [];
  const config = { url: "http://127.0.0.1:4719", identitySecret: secret(), mail: async message => mailbox.push(message) };
  const settings = signInConfig(store, config);
  await migrateCore(store, settings);
  await store.exec(onboardingSchema);
  const auth = betterAuth(settings);
  const call = onboarding(store, config, auth);
  const login = { email, password: secret() };
  const finish = () => ({ ...login, name: "Owner", code: mailbox.at(-1).code });
  return { store, config, auth, call, mailbox, login, finish };
}

test("mail is opt-in, signup stays disabled, and only the recipient can choose a password", async t => {
  const { store, config, auth, call, mailbox, login, finish } = await fixture(t);
  const disabled = onboarding(store, { ...config, mail: undefined }, auth);
  for (const action of ["start", "finish", "workspace"]) await assert.rejects(disabled(action, {}), refused(404));
  await assert.rejects(auth.api.signUpEmail({ body: { name: "Owner", ...login } }), /not enabled/);
  await assert.rejects(call("start", login), refused(400));
  await assert.rejects(call("start", { email: "bad@example.test\r\nbcc:someone@example.test" }), refused(400));
  assert.equal(mailbox.length, 0);
  assert.deepEqual(await call("start", { email: " Owner@Example.Test " }), {});
  assert.equal(mailbox.length, 1);
  const [{ email: recipient, code, expires }] = mailbox;
  assert.equal(recipient, email);
  assert.match(code, /^[A-Za-z0-9_-]{43}$/);
  assert(expires > now() && expires <= now() + 600);
  const row = await store.one("SELECT * FROM split_onboarding_codes");
  assert.match(row.digest, /^[a-f0-9]{64}$/);
  assert(!JSON.stringify(row).includes(code) && !JSON.stringify(row).includes(email));
  for (const change of [{ email: "other@example.test" }, { code: secret() }, { password: "short" }, { name: "" }]) {
    await assert.rejects(call("finish", { ...finish(), ...change }), refused(400));
  }
  assert.equal(await store.one(`SELECT * FROM "user"`), undefined);
  const attempts = await Promise.allSettled([call("finish", finish()), call("finish", finish())]);
  assert.deepEqual(attempts.find(r => r.status === "fulfilled").value, {});
  assert(refused(400)(attempts.find(r => r.status === "rejected").reason));
  await assert.rejects(call("finish", finish()), refused(400));
  assert.equal(await store.one("SELECT * FROM session"), undefined);
  assert.equal(await store.one("SELECT * FROM workspaces"), undefined);
  assert.notEqual((await store.one("SELECT password FROM account")).password, login.password);
  const { user } = await auth.api.signInEmail({ body: login });
  assert.equal(user.email, email);
  assert.equal(user.emailVerified, true);
  assert.equal(user.name, "Owner");
});

test("issuance is bounded across handlers and a resend retires the old code", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const { store, config, auth, call, mailbox, finish } = await fixture(t);
  const other = onboarding(store, config, auth);
  await Promise.all([call("start", { email }), other("start", { email: email.toUpperCase() })]);
  assert.equal(mailbox.length, 1);
  const first = finish();
  t.mock.timers.tick(60_000);
  await call("start", { email });
  assert.equal(mailbox.length, 2);
  await assert.rejects(other("finish", first), refused(400));
  for (let i = 0; i < 100; i++) await other("start", { email: `user${i}@example.test` });
  assert.equal(mailbox.length, 100);
  t.mock.timers.tick(600_000);
  await assert.rejects(call("finish", { ...first, code: mailbox[1].code }), refused(400));
  await call("start", { email });
  assert.equal(mailbox.length, 101);
  assert.equal((await store.all("SELECT * FROM split_onboarding_codes")).length, 1);
});

test("delivery failures fail closed without exposing the failed code or dropping the throttle", async t => {
  const { store, config, auth, call, mailbox, finish } = await fixture(t);
  const broken = onboarding(store, { ...config, mail: async message => {
    mailbox.push(message);
    throw new Error(message.code);
  } }, auth);
  await assert.rejects(broken("start", { email }), e => refused(503)(e) && !e.message.includes(mailbox[0].code));
  await assert.rejects(call("finish", finish()), refused(400));
  await call("start", { email });
  assert.equal(mailbox.length, 1);
});

test("a mailer cannot activate a pending or superseded code by finishing late", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const { store, config, auth, call, mailbox, finish } = await fixture(t);
  const sent = Promise.withResolvers(), delivered = Promise.withResolvers();
  const slow = onboarding(store, { ...config, mail: message => {
    mailbox.push(message);
    sent.resolve();
    return delivered.promise;
  } }, auth);
  const pending = slow("start", { email });
  await sent.promise;
  const first = finish();
  await assert.rejects(call("finish", first), refused(400));
  t.mock.timers.tick(60_000);
  await call("start", { email });
  delivered.resolve();
  await pending;
  await assert.rejects(call("finish", first), refused(400));
  await call("finish", finish());
});

test("onboarding never links, verifies or replaces an account created while a code was in flight", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const { store, call, mailbox, finish } = await fixture(t);
  await call("start", { email });
  await store.run(`INSERT INTO "user"(id,name,email,"emailVerified","createdAt","updatedAt")
    VALUES('existing','Original',?,FALSE,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)`, email);
  await assert.rejects(call("finish", finish()), refused(400));
  await assert.rejects(call("workspace", { name: "Team" }, "existing"), refused(403));
  const user = await store.one(`SELECT * FROM "user"`);
  assert.equal(user.emailVerified, 0);
  assert.equal(user.name, "Original");
  assert.equal(await store.one("SELECT * FROM account"), undefined);
  t.mock.timers.tick(61_000);
  assert.deepEqual(await call("start", { email }), {});
  assert.equal(mailbox.length, 1);
});

test("workspace retries create only one unpaid workspace for the authenticated owner", async t => {
  const { store, call, finish } = await fixture(t);
  await call("start", { email });
  await call("finish", finish());
  const { id: member } = await store.one(`SELECT id FROM "user"`);
  const input = { name: "Team" };
  await assert.rejects(call("workspace", input), refused(401));
  await assert.rejects(call("workspace", { ...input, owner: "other" }, member), refused(400));
  await assert.rejects(call("workspace", { ...input, plan: "pro" }, member), refused(400));
  const [first, second] = await Promise.all([call("workspace", input, member), call("workspace", input, member)]);
  assert.deepEqual(first, second);
  await assert.rejects(call("workspace", { name: "Other" }, member), refused(409));
  const rows = await store.all("SELECT * FROM workspaces");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, first.id);
  assert.equal(rows[0].owner, member);
  assert.equal(rows[0].name, "Team");
  assert.equal(rows[0].plan, null);
  assert.equal(rows[0].expires, null);
  assert.throws(() => store.paid(rows[0]), refused(402));
  const members = await store.all("SELECT * FROM members");
  assert.equal(members.length, 1);
  assert.equal(members[0].user, member);
  assert.equal((await store.one("SELECT role FROM member_details WHERE member=?", member)).role, "owner");
});
