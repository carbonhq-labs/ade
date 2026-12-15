import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { field, Refusal, requireThat } from "./plans.mjs";

const filters = {
  interval: [], manual: [],
  github: ["repo", "event", "action", "branch", "author", "label", "contains"],
  slack: ["team", "channel", "author", "contains"],
  webhook: ["contains"],
};
const githubEvents = ["push", "pull_request", "issues", "issue_comment", "pull_request_review", "check_run", "workflow_run"];
const team = /^T[A-Z0-9]+$/, channel = /^[CGD][A-Z0-9]+$/, user = /^[UW][A-Z0-9]+$/;
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
const string = value => typeof value === "string" && value.trim().length > 0;

export function normalizeTrigger(input = { type: "interval" }) {
  requireThat(object(input) && typeof input.type === "string" && Object.hasOwn(filters, input.type), "Choose an automation trigger.");
  const { type } = input;
  const trigger = { type };
  for (const key of Object.keys(input)) {
    if (key === "type") continue;
    requireThat(filters[type].includes(key), "Check the trigger fields.");
    if (input[key] === "" || input[key] === undefined) continue;
    trigger[key] = field(input[key], key, key === "contains" ? 500 : 200);
    requireThat(!/[\x00-\x1f\x7f]/.test(trigger[key]), `Check ${key}.`);
  }
  if (type === "github") {
    requireThat(trigger.repo && /^[a-z0-9][a-z0-9-]*\/[a-z0-9_][a-z0-9._-]*$/i.test(trigger.repo), "Use a GitHub repository such as owner/repo.");
    requireThat(githubEvents.includes(trigger.event), "Choose a supported GitHub event.");
    requireThat(!trigger.action || /^[a-z][a-z0-9_]*$/.test(trigger.action), "Use one GitHub action.");
    requireThat(!trigger.author || /^[a-z0-9][a-z0-9_-]*$/i.test(trigger.author), "Use one GitHub login.");
  }
  if (type === "slack") {
    requireThat(team.test(trigger.team) && channel.test(trigger.channel), "Enter Slack team and channel IDs.");
    requireThat(!trigger.author || user.test(trigger.author), "Enter one Slack user ID.");
  }
  return trigger;
}

const invalid = "Invalid automation delivery.";

function verify(secret, body, signature, prefix, base = "") {
  requireThat(typeof signature === "string" && signature.startsWith(prefix) &&
    /^[a-f0-9]{64}$/.test(signature.slice(prefix.length)) &&
    timingSafeEqual(createHmac("sha256", secret).update(base).update(body).digest(),
      Buffer.from(signature.slice(prefix.length), "hex")), invalid, 401);
}

function fresh(timestamp, at) {
  requireThat(typeof timestamp === "string" && /^\d{1,12}$/.test(timestamp) &&
    Math.abs(at - Number(timestamp)) <= 300, invalid, 401);
}

function payload(body) {
  try {
    const data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
    if (object(data)) return data;
  } catch {}
  throw new Refusal(400, invalid);
}

function matches(trigger, text) {
  return !trigger.contains || text.toLowerCase().includes(trigger.contains.toLowerCase());
}

function delivery(type, key, text, secret) {
  const id = createHash("sha256").update(type + ":").update(key).digest("hex");
  const clean = text.replace(/[\p{Cc}\p{Bidi_Control}]/gu, " ").trim().replaceAll(secret, "[redacted]");
  requireThat(clean, invalid);
  return { id, text: clean.slice(0, 2600).toWellFormed() };
}

function slack(trigger, secret, headers, body, at) {
  const timestamp = headers["x-slack-request-timestamp"];
  fresh(timestamp, at);
  verify(secret, body, headers["x-slack-signature"], "v0=", `v0:${timestamp}:`);
  const data = payload(body);
  if (data.type === "url_verification") {
    requireThat(string(data.challenge) && data.challenge.length <= 256 && !data.challenge.includes(secret) &&
      !/[\x00-\x1f\x7f]/.test(data.challenge), invalid);
    return { challenge: data.challenge };
  }
  const e = data.event;
  if (data.type !== "event_callback" || data.team_id !== trigger.team || e?.channel !== trigger.channel ||
    [e.team, e.user_team, e.source_team].some(id => id != null && id !== trigger.team) ||
    !["message", "app_mention"].includes(e.type) ||
    e.subtype || e.bot_id || e.bot_profile || e.app_id || typeof e.user !== "string" || !user.test(e.user) ||
    (trigger.author && e.user !== trigger.author) || !string(e.text) || !matches(trigger, e.text)) return null;
  requireThat(string(data.event_id) && data.event_id.length <= 128, invalid);
  return delivery("slack", data.event_id, `Slack ${e.channel} by ${e.user}: ${e.text}`, secret);
}

function githubContext(event, data) {
  if (event === "push") {
    if (!string(data.ref) || !/^refs\/(heads|tags)\/.+/.test(data.ref) || !string(data.after) ||
      !/^[0-9a-f]{40}$/.test(data.after)) return null;
    const branch = data.ref.startsWith("refs/heads/") ? data.ref.slice("refs/heads/".length) : null;
    return { branch, fields: [data.ref, data.after, data.head_commit?.message] };
  }
  if (!string(data.action)) return null;
  if (event === "check_run" || event === "workflow_run") {
    const run = data[event];
    if (!Number.isSafeInteger(run?.id) || run.id <= 0 || !string(run.name)) return null;
    const branch = event === "check_run" ? run.check_suite?.head_branch : run.head_branch;
    return { branch, fields: [run.name, run.display_title, run.status, run.conclusion, run.head_sha] };
  }
  const item = event === "issues" || event === "issue_comment" ? data.issue : data.pull_request;
  if (!Number.isSafeInteger(item?.number) || item.number <= 0 || !string(item.title) ||
    (event === "issue_comment") !== object(data.comment) ||
    (event === "pull_request_review") !== object(data.review) || data.thread ||
    data.sub_issue || data.parent_issue || data.blocking_issue || data.blocked_issue) return null;
  const context = { number: item.number, labels: item.labels, branch: item.base?.ref };
  if (event === "issue_comment") {
    if (!string(data.comment.body)) return null;
    return { ...context, fields: [item.title, data.comment.body] };
  }
  if (event === "pull_request_review") {
    if (!string(data.review.state)) return null;
    return { ...context, fields: [item.title, data.review.state, data.review.body] };
  }
  return { ...context, fields: [item.title, item.body] };
}

function github(trigger, secret, headers, body) {
  verify(secret, body, headers["x-hub-signature-256"], "sha256=");
  const { event } = trigger;
  if (headers["x-github-event"] !== event) return null;
  const data = payload(body);
  const repo = data.repository?.full_name;
  const sender = data.sender?.login;
  const bot = data.sender?.type === "Bot" || (string(sender) && sender.toLowerCase().endsWith("[bot]"));
  if (!string(repo) || repo.toLowerCase() !== trigger.repo.toLowerCase() ||
    (bot && event !== "check_run" && event !== "workflow_run") ||
    (trigger.author && (!string(sender) || sender.toLowerCase() !== trigger.author.toLowerCase())) ||
    (trigger.action && data.action !== trigger.action)) return null;
  const context = githubContext(event, data);
  if (!context) return null;
  const { branch, labels, number, fields } = context;
  if (trigger.branch && branch !== trigger.branch) return null;
  if (trigger.label && (!Array.isArray(labels) ||
    !labels.some(l => string(l?.name) && l.name.toLowerCase() === trigger.label.toLowerCase()))) return null;
  const content = fields.filter(string).join(" ");
  if (!matches(trigger, content)) return null;
  const title = ["GitHub", repo, event, data.action, number && `#${number}`, branch, sender].filter(string).join(" ");
  return delivery("github", body, `${title}: ${content}`, secret);
}

export function parseDelivery(trigger, secret, headers, body, at) {
  requireThat(string(secret) && object(headers) && Buffer.isBuffer(body), invalid, 401);
  if (trigger.type === "github") return github(trigger, secret, headers, body);
  if (trigger.type === "slack") return slack(trigger, secret, headers, body, at);
  requireThat(trigger.type === "webhook", invalid, 401);
  const timestamp = headers["x-carbon-timestamp"];
  const key = headers["x-carbon-delivery"];
  fresh(timestamp, at);
  requireThat(typeof key === "string" && /^[a-zA-Z0-9_.:-]{1,128}$/.test(key), invalid, 401);
  verify(secret, body, headers["x-carbon-signature"], "sha256=", `${timestamp}.${key}.`);
  const data = payload(body);
  requireThat(Object.keys(data).length === 1 && string(data.text), "Send a JSON object with a text field.");
  return matches(trigger, data.text) ? delivery("webhook", key, data.text, secret) : null;
}
