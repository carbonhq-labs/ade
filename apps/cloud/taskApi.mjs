import { createHmac, hkdfSync } from "node:crypto";
import { apiEvents } from "./apiEvents.mjs";
import { apiKeys } from "./apiKeys.mjs";
import { credential } from "./artifactPolicy.mjs";
import { canRun, field, now, Refusal, requireThat } from "./plans.mjs";
import { recordActivity } from "./settings.mjs";

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const unavailable = "Task unavailable.";

function message(data, reply) {
  const fields = reply ? ["requestId","prompt","delivery"] : ["requestId","prompt"];
  requireThat(data && typeof data === "object" && !Array.isArray(data) &&
    Object.keys(data).every(key => fields.includes(key)), "Unexpected request fields.");
  requireThat(typeof data.requestId === "string" && uuid.test(data.requestId), "Use a lowercase UUID for requestId.");
  const prompt = field(data.prompt, "prompt", 16000);
  requireThat(prompt.isWellFormed() && !credential.test(prompt), "Remove possible credentials from the prompt.");
  requireThat(data.delivery === undefined || ["queue","steer"].includes(data.delivery), "Choose queue or steer.");
  return { prompt, requestId: data.requestId, delivery: data.delivery };
}

export function taskApi(store, fleet, models, catalog, authSecret, split) {
  const { one, run, paid, atomic } = store;
  const { manage, authenticate, byId, desktop } = apiKeys(store, models, catalog, split?.verify);
  const events = apiEvents(store);
  const identity = hkdfSync("sha256", authSecret, "", "carbon/api-request/v1", 32);
  const workflows = !!(split?.workflowSecret || split?.workflows);

  async function target({ key, w, member, policy }, id, write = false) {
    const m = await fleet.access(w.id, member, id, write);
    requireThat(m.project === key.project && ["task","atom"].includes(m.kind) &&
      !["deleted","deleting"].includes(m.state), unavailable, 403);
    if (key.desktop) requireThat((m.kind === "task" || workflows) && m.creator === member && m.audience === "private" &&
      (!write || m.size === policy.size), unavailable, 403);
    if (write) {
      requireThat(m.harness === policy.harness && m.modelProvider === policy.modelProvider, unavailable, 403);
      requireThat(catalog.sizes.some(s => s.id === m.size && s.weight === m.weight && canRun(w.plan, s)),
        "Machine size unavailable.", 403);
    }
    return m;
  }

  async function write(check, id, { requestId, prompt, delivery }, claim) {
    const { key, member, w, policy } = await check();
    const user = await one(`SELECT id,name FROM "user" WHERE id=?`, member);
    requireThat(user, "Account unavailable.", 403);
    const atom = workflows && key.desktop && claim?.job.desktop?.kind === "atom";
    const fingerprint = createHmac("sha256", identity)
      .update(JSON.stringify([key.project, id, prompt, delivery, ...atom ? ["atom"] : []])).digest("hex");
    const request = [w.id, member, requestId];
    const prior = await one("SELECT * FROM api_writes WHERE workspace=? AND member=? AND request=?", ...request);
    if (prior) {
      requireThat(prior.digest === fingerprint, "This requestId was used for different work.", 409);
      await target(await check(), prior.machine, true);
      requireThat(prior.accepted, "Delivery is unconfirmed. Check the task in Carbon before sending anything else.", 409);
      return { taskId: prior.machine, requestId, deduped: true };
    }
    let reserved = false, pinned = false;
    const api = {
      check,
      async admit(m, resuming = false) {
        const current = await check(true);
        if (claim && !id) await split.capacity(current.w.id);
        if (id) {
          const live = await target(current, id, true);
          requireThat(live.session === m.session && (resuming ? live.state === "stopped" :
            live.state === "running" && live.deadline > now()), "Task changed.", 409);
        }
        if (!reserved) {
          const at = now();
          const result = await run(`INSERT INTO api_writes(workspace,member,request,issuer,digest,created,machine)
            VALUES(?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`, ...request, key.id, fingerprint, at, m.id);
          requireThat(result.changes, "Request already submitted. Retry with the same requestId.", 409);
          const { count } = await one("SELECT COUNT(*) AS count FROM api_writes WHERE issuer=? AND created>=?", key.id, at - at % 86400);
          requireThat(Number(count) <= policy.dailyLimit, "Daily API write limit reached.", 429);
        }
        const { model, github } = policy.consent;
        pinned = (await run("INSERT INTO api_pins VALUES(?,?,?) ON CONFLICT DO NOTHING", m.id, model, github)).changes;
        const pin = await one("SELECT * FROM api_pins WHERE machine=?", m.id);
        requireThat(pin.model === model && pin.github === github, "Wait for the previous API work to settle.", 409);
      },
      async release(machine) {
        await run("DELETE FROM api_writes WHERE workspace=? AND member=? AND request=? AND machine=? AND accepted=0", ...request, machine);
        if (pinned) await run("DELETE FROM api_pins WHERE machine=?", machine);
      },
      async accept(m, chat) {
        if (key.desktop && chat) await split.chats.save(m, chat);
        await run("UPDATE api_writes SET accepted=1 WHERE workspace=? AND member=? AND request=? AND machine=?", ...request, m.id);
        await recordActivity(store, id ? "apiTaskReply" : "apiTaskCreate", member, { workspace: w.id });
      },
    };
    if (id) {
      const m = await target({ key, member, w, policy }, id, true);
      if (workflows && key.desktop && m.kind === "atom" && m.state === "stopped") {
        await fleet.apiResume(w, user, id, api);
        reserved = true;
      }
      await fleet.apiReply(w, user, { id, prompt, delivery }, api);
    } else {
      const result = await fleet.apiCreate(w, user, {
        name: prompt, kind: atom ? "atom" : "task", audience: "private", project: key.project,
        harness: policy.harness, modelProvider: policy.modelProvider, size: policy.size,
        expectedSetup: policy.consent.setup, expectedCopy: policy.consent.copy,
      }, api);
      id = result.id;
    }
    await target(await check(), id, true);
    return { taskId: id, requestId, deduped: false };
  }

  async function execute(claim) {
    const { job } = claim;
    const reply = job.action === "reply";
    requireThat(reply ? uuid.test(job.machine) : job.action === "create" && job.machine === null, unavailable, 403);
    requireThat(!job.desktop || split.chats, unavailable, 403);
    const resolve = job.desktop ? lock => desktop(job.workspace, job.member, job.desktop, lock)
      : byId(job.keyId, reply ? "tasks:reply" : "tasks:create");
    const check = async lock => {
      const context = await resolve(lock);
      requireThat(context.key.id === job.keyId && context.w.id === job.workspace && context.member === job.member &&
        job.expires > now(), unavailable, 403);
      await split.validate(claim);
      return context;
    };
    const body = { requestId: job.requestId, prompt: job.prompt };
    if (job.delivery !== undefined) body.delivery = job.delivery;
    return write(check, job.machine ?? undefined, message(body, reply), claim);
  }

  async function enqueue(context, id, data, desktop) {
    const { key, w, member } = context;
    if (id) await target(context, id, true);
    const job = await split.queue.enqueue({ ...data, workspace: w.id, member, keyId: key.id,
      expires: Math.min(w.expires, key.expires, context.verifiedUntil ?? Infinity),
      action: id ? "reply" : "create", machine: id ?? null, desktop });
    if (job.taskId) await target(context, job.taskId);
    return job;
  }

  async function desktopTask(action, workspace, member, session, body) {
    requireThat(split?.chats, unavailable, 404);
    const { workspace: _, project, id, size, consent, kind, ...data } = body;
    requireThat(kind === undefined || (workflows && action === "create" && kind === "atom"), "Invalid machine kind.");
    const reply = action === "reply";
    requireThat(reply || action === "read" ? typeof id === "string" && uuid.test(id) : id === undefined, unavailable);
    return atomic(async () => {
      if (reply || action === "create") {
        const input = message(data, reply);
        if (kind === "atom") field(input.prompt, "Atom name");
        const context = await desktop(workspace, member, { session, project, size, consent }, true);
        return enqueue(context, id, input, { session, project, size, consent: context.policy.consent, kind });
      }
      const { w, key } = await desktop(workspace, member, { session, project }, false, true);
      if (action === "read") {
        const m = await target({ w, member, key }, id);
        return split.chats.read(m);
      }
      requireThat(action === "receipt" && typeof data.requestId === "string" && uuid.test(data.requestId), "Unknown request.", 404);
      const result = await split.queue.lookup({ workspace, member, keyId: key.id, requestId: data.requestId });
      if (result.taskId) await target({ w, member, key }, result.taskId);
      return result;
    });
  }

  async function handle(req, res, path, read, json) {
    requireThat(catalog.apiAccess, "API access is unavailable.", 403);
    requireThat(req.url === path, "Use the API path without query parameters.");
    const auth = scope => authenticate(req.headers.authorization, scope);
    const receipt = /^\/api\/v1\/requests\/([^/]+)$/.exec(path);
    if (split && receipt && req.method === "GET") {
      requireThat(uuid.test(receipt[1]), "Unknown request.", 404);
      const { key, w, member } = await auth("receipt")();
      const result = await split.queue.lookup({ workspace: w.id, member, keyId: key.id, requestId: receipt[1] });
      if (result.taskId) await target({ key, w, member }, result.taskId);
      return json(result);
    }
    if (path === "/api/v1/usage" && req.method === "GET") {
      const check = auth("usage:read");
      return json(await atomic(async () => {
        const { w } = await check(true);
        const plan = paid(w);
        const { used, reserved } = await store.allowance(w);
        const limit = plan.minutes * 60;
        return { workspace: w.id, plan: plan.id, periodStart: w.period, periodEnd: w.expires, unit: "weighted_seconds",
          limit, used, reserved, available: Math.max(0, limit - reserved) };
      }));
    }
    const route = /^\/api\/v1\/tasks\/([^/]+)\/(events|replies)$/.exec(path);
    const id = route?.[1];
    if (id) requireThat(uuid.test(id), unavailable, 404);
    if (route?.[2] === "events" && req.method === "GET") {
      const check = auth("tasks:events");
      return events.stream(req, res, async () => {
        const context = await check();
        await target(context, id);
        return { machine: id, user: context.member, workspace: context.w.id };
      });
    }
    requireThat(req.method === "POST" && (path === "/api/v1/tasks" || route?.[2] === "replies"), "Unknown API route.", 404);
    const check = auth(id ? "tasks:reply" : "tasks:create");
    requireThat(/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? ""), "Send JSON.", 415);
    const data = message(JSON.parse((await read(req, 100 * 1024)).toString("utf8")), !!id);
    try {
      if (split) {
        const result = await atomic(async () => enqueue(await check(true), id, data));
        return json(result, ["queued","claimed"].includes(result.state) ? 202 : 200);
      }
      const receipt = await write(check, id, data);
      json(receipt, receipt.deduped ? 200 : id ? 202 : 201);
    } catch (error) {
      if (error instanceof Refusal) throw error;
      throw new Refusal(502, "Delivery could not be confirmed. Retry only with the same requestId.");
    }
  }
  return { handle, manage, execute, desktopTask, close: events.close };
}
