import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { normalizeTrigger, parseDelivery } from "./automationTriggers.mjs";
import { Refusal } from "./plans.mjs";

const now = 1_750_000_000;
const secret = "local-automation-test-key";
const webhook = { type: "webhook" };
const slack = { type: "slack", team: "T123", channel: "C987" };
const github = { type: "github", repo: "org/repo", event: "pull_request" };
const signed = (body, prefix = "") => createHmac("sha256", secret).update(Buffer.concat([Buffer.from(prefix), body])).digest("hex");
const refused = status => e => e instanceof Refusal && e.status === status && !e.message.includes(secret);

function send(trigger, data, overrides = {}, at = now) {
  const body = Buffer.isBuffer(data) ? data : Buffer.from(JSON.stringify(data, null, 2) + "\n");
  const headers = {
    github: {
      "x-hub-signature-256": "sha256=" + signed(body),
      "x-github-delivery": "72d3162e-cc78-11e3-81ab-4c9367dc0958",
      "x-github-event": trigger.event,
    },
    slack: {
      "x-slack-request-timestamp": String(now),
      "x-slack-signature": "v0=" + signed(body, `v0:${now}:`),
    },
    webhook: {
      "x-carbon-timestamp": String(now),
      "x-carbon-delivery": "alert-1",
      "x-carbon-signature": "sha256=" + signed(body, `${now}.alert-1.`),
    },
  }[trigger.type];
  return parseDelivery(normalizeTrigger(trigger), secret, { ...headers, ...overrides }, body, at);
}

test("one typed trigger with only the supported literal filters", () => {
  assert.deepEqual(normalizeTrigger(), { type: "interval" });
  assert.deepEqual(normalizeTrigger({ type: "manual" }), { type: "manual" });
  assert.deepEqual(normalizeTrigger({ ...github, repo: " org/repo ", label: "", contains: " .* " }),
    { ...github, contains: ".*" });
  for (const input of [null, [], {}, { type: "constructor" }, { type: "manual", repo: "org/repo" },
    { ...github, event: "ping" }, { ...github, repo: "org/.." }, { ...github, repo: "a/b/c" },
    { ...github, action: "opened,closed" }, { ...github, author: ["pat"] }, { ...github, label: "a\nb" },
    { ...slack, team: "" }, { ...slack, channel: "#general" }, { ...slack, author: "@pat" },
    { ...slack, slackSecret: secret }, { ...webhook, contains: "x".repeat(501) }, { ...webhook, signingSecret: secret }]) {
    assert.throws(() => normalizeTrigger(input), refused(400));
  }
});

test("authenticate the exact bytes before decoding, filtering or answering challenges", () => {
  for (const [trigger, header] of [[github, "x-hub-signature-256"], [slack, "x-slack-signature"], [webhook, "x-carbon-signature"]]) {
    for (const signature of [undefined, secret, "sha256=" + "0".repeat(64), "v0=" + "0".repeat(64), ["bad"]]) {
      assert.throws(() => send(trigger, Buffer.from("not JSON"), { [header]: signature }), refused(401));
    }
    assert.throws(() => send(trigger, Buffer.from("not JSON")), refused(400));
  }
  const challenge = { type: "url_verification", challenge: "proof", token: "legacy" };
  assert.throws(() => send(slack, challenge, { "x-slack-signature": undefined }), refused(401));
  assert.deepEqual(send(slack, challenge), { challenge: "proof" });
  assert.throws(() => send(slack, { ...challenge, challenge: secret }), refused(400));
  assert.throws(() => send(github, {}, { "x-github-event": "ping", "x-hub-signature-256": "" }), refused(401));
  assert.throws(() => parseDelivery(webhook, "", {}, Buffer.alloc(0), now), refused(401));
});

const pr = { number: 7, title: "Fix A.*B", base: { ref: "main" }, head: { ref: "dev" },
  labels: [{ name: "bug" }], body: "Review the fix", user: { login: "owner" } };
const change = { action: "opened", repository: { full_name: "ORG/repo" }, sender: { login: "Pat" },
  pull_request: pr, number: 7, installation: { token: "must-not-appear" } };

test("GitHub deduplicates on the signed payload, not the unsigned delivery or event headers", () => {
  const first = send(github, change);
  assert.match(first.id, /^[a-f0-9]{64}$/);
  assert.match(first.text, /#7.*Fix A\.\*B/);
  assert.doesNotMatch(first.text, /must-not-appear/);
  assert.deepEqual(send(github, change, { "x-github-delivery": "12d3162e-cc78-11e3-81ab-4c9367dc0958" }), first);
  assert.notEqual(send(github, { ...change, action: "edited" }).id, first.id);
  assert.equal(send(github, change, { "x-github-event": "ping" }), null);
  assert.equal(send(github, change, { "x-github-event": "issues" }), null);
  assert.equal(send(github, { ...change, review: { state: "approved" } }), null);
  assert.equal(send(github, { ...change, comment: { body: "review comment" } }), null);
  assert.equal(send(github, { ...change, sender: { login: "app[bot]" } }), null);
  assert.equal(send(github, { ...change, sender: { type: "Bot" } }), null);
  assert.throws(() => send(github, change, { "x-hub-signature-256": "sha256=" + signed(Buffer.from(JSON.stringify(change))) }), refused(401));
});

test("GitHub filters apply together to the repository, event action, base branch, sender, labels and literal content", () => {
  const trigger = { ...github, action: "opened", branch: "main", author: "pat", label: "Bug", contains: "a.*b" };
  assert.ok(send(trigger, change));
  for (const mismatch of [{ repo: "org/other" }, { action: "closed" }, { branch: "dev" },
    { author: "owner" }, { label: "bugs" }, { contains: "A.+B" }, { contains: "must-not-appear" }]) {
    assert.equal(send({ ...trigger, ...mismatch }, change), null);
  }
});

test("an automated GitHub check can match a CI failure without enabling bot comments", () => {
  const trigger = { ...github, event: "check_run", action: "completed", contains: "failure" };
  const data = { repository: change.repository, sender: { type: "Bot", login: "github-actions[bot]" }, action: "completed",
    check_run: { id: 41, name: "check", conclusion: "failure" } };
  assert.match(send(trigger, data).text, /check failure/);
  assert.equal(send(trigger, { ...data, check_run: { ...data.check_run, conclusion: "success" } }), null);
});

test("GitHub requires the signed shape for each event and selects only its context", () => {
  const base = { repository: change.repository, sender: change.sender, action: "completed" };
  const issue = { number: 1, title: "Problem", body: "Broken" };
  const run = { id: 21, name: "Tests", conclusion: "failure" };
  for (const [event, data, text] of [
    ["push", { ref: "refs/heads/main", after: "a".repeat(40), head_commit: { message: "Commit" } }, "Commit"],
    ["issues", { issue, action: "opened" }, "Broken"],
    ["issue_comment", { issue, action: "created", comment: { body: "New comment" } }, "New comment"],
    ["pull_request_review", { pull_request: pr, action: "submitted", review: { state: "approved" } }, "approved"],
    ["check_run", { check_run: { ...run, check_suite: { head_branch: "main" } } }, "failure"],
    ["workflow_run", { workflow_run: { ...run, head_branch: "main" } }, "failure"],
  ]) {
    const trigger = { ...github, event, contains: text, branch: event.startsWith("issue") ? "" : "main" };
    assert.ok(send(trigger, { ...base, ...data }).text.includes(text));
    assert.equal(send({ ...github, event }, change), null);
  }
  assert.equal(send({ ...github, event: "issues" }, { ...base, issue, comment: { body: "other" } }), null);
  assert.equal(send({ ...github, event: "issues" }, { ...base, issue, sub_issue: { number: 2 } }), null);
  assert.equal(send({ ...github, event: "push", branch: "main" }, { ...base, ref: "refs/tags/main", after: "f".repeat(40) }), null);
});

const message = { type: "message", channel: slack.channel, user: "U123", text: "Send [Alert] ☁" };
const callback = { type: "event_callback", team_id: slack.team, event_id: "Ev123", event: message, token: "legacy" };

test("Slack accepts signed human messages and mentions only for this team, channel and author", () => {
  const trigger = { ...slack, author: "U123", contains: "[alert]" };
  const first = send(trigger, callback);
  assert.match(first.text, /Send \[Alert\] ☁/);
  assert.doesNotMatch(first.text, /legacy/);
  assert.equal(send(trigger, { ...callback, event: { ...message, type: "app_mention" } }).id, first.id);
  assert.notEqual(send(trigger, { ...callback, event_id: "Ev456" }).id, first.id);
  assert.equal(send(trigger, { ...callback, team_id: "T456" }), null);
  assert.equal(send({ ...trigger, contains: "sender" }, callback), null);
  for (const mismatch of [{ type: "reaction_added" }, { channel: "C111" }, { team: "T456" }, { user: "U999" },
    { source_team: "T456" }, { user_team: "T456" },
    { bot_id: "B111" }, { bot_profile: {} }, { subtype: "message_changed" }, { subtype: "bot_message" }]) {
    assert.equal(send(trigger, { ...callback, event: { ...message, ...mismatch } }), null);
  }
  assert.throws(() => send(slack, { ...callback, event_id: undefined }), refused(400));
});

test("Slack and webhook timestamps are signed and at most five minutes from local time", () => {
  for (const [trigger, data, header] of [[slack, callback, "x-slack-request-timestamp"], [webhook, { text: "ok" }, "x-carbon-timestamp"]]) {
    for (const offset of [-301, 301]) assert.throws(() => send(trigger, data, {}, now + offset), refused(401));
    for (const offset of [-300, 300]) assert.ok(send(trigger, data, {}, now + offset));
    for (const value of [undefined, String(now + 1), `${now}.0`, [String(now)]]) {
      assert.throws(() => send(trigger, data, { [header]: value }), refused(401));
    }
  }
});

test("webhooks bind a unique ID and only accept signed JSON text, with bounded sanitized output", () => {
  const data = { text: `Ready!\u0000\u202e\n${secret}${"☁️".repeat(2000)}` };
  const result = send({ ...webhook, contains: "ready!" }, data);
  assert.equal(result.text.length, 2600);
  assert.ok(!result.text.includes(secret));
  assert.doesNotMatch(result.text, /[\u0000\u202e\n]/);
  assert.equal(send(webhook, { text: "Other request" }).id, result.id);
  assert.equal(send({ ...webhook, contains: "r.*y" }, data), null);
  assert.throws(() => send(webhook, data, { "x-carbon-delivery": "alert-2" }), refused(401));
  for (const bad of [[], {}, { text: {} }, { text: " " }, { text: "ok", other: secret },
    Buffer.from('{"text":"\xff"}', "latin1")]) assert.throws(() => send(webhook, bad), refused(400));
});
