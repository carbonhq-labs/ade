import { createHmac, hkdfSync } from "node:crypto";
import { automations } from "./automations.mjs";
import { automationQueue } from "./automationQueue.mjs";
import { credential } from "./artifactPolicy.mjs";
import { now, requireThat } from "./plans.mjs";
import { reviews } from "./reviews.mjs";
import { hash } from "./store.mjs";

const commands = new Set(["scheduleList", "scheduleCreate", "scheduleRun", "scheduleEnable", "schedulePause",
  "scheduleDelete", "reviewSettings"]);
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const issuer = (workspace, member, session) => "workflow:" + hash(JSON.stringify([workspace, member, session]));
const box = ({ store, workflowSecret }) => automationQueue(store,
  hkdfSync("sha256", workflowSecret, "", "carbon/workflow-results/v1", 32));

async function authorize(app, workspace, member, session) {
  const w = await app.store.access(workspace, member, true, true);
  const { verifiedUntil } = await app.verify(w, member);
  const login = await app.store.one(`SELECT "expiresAt" FROM session WHERE id=? AND "userId"=?`, session, member);
  const expires = Math.min(verifiedUntil, Math.floor(new Date(login?.expiresAt).getTime() / 1000));
  requireThat(expires > now(), "Sign in again.", 403);
  return { w, expires };
}

export async function workflowApi(app, models, catalog, url) {
  const { store, queue, workflowSecret } = app;
  const results = box(app);
  const ingress = await automations({
    ...store,
    async access(...args) {
      const w = await store.access(...args);
      await app.verify(w, args[1]);
      return w;
    },
  }, null, { ...catalog, privateWorkflows: true, automationEvents: true },
  { authSecret: workflowSecret, models, url, ingressOnly: true });

  function request(route, member, session, body) {
    const { workspace, requestId, action, data, ...extra } = body;
    requireThat(typeof requestId === "string" && uuid.test(requestId) && !Object.keys(extra).length, "Check the workflow request.");
    return store.atomic(async () => {
      const { expires } = await authorize(app, workspace, member, session);
      const identity = { workspace, member, requestId, keyId: issuer(workspace, member, session) };
      let receipt;
      if (route === "submit") {
        requireThat(commands.has(action) && data && typeof data === "object" && !Array.isArray(data) &&
          !["workspace","session","requestId"].some(k => Object.hasOwn(data, k)), "Check the workflow command.");
        for (const key of ["name","prompt","instructions"]) {
          if (data[key] != null) requireThat(typeof data[key] === "string" && !credential.test(data[key]),
            "Remove credentials from workflow instructions.");
        }
        receipt = await queue.enqueue({ ...identity, expires, action: "workflow", workflow: { session, action, data } });
      } else {
        receipt = await queue.lookup(identity);
      }
      if (receipt.state !== "succeeded") return receipt;
      const row = await store.one("SELECT payload FROM workflow_results WHERE job=? AND expires>?", receipt.id, now());
      requireThat(row, "This result expired. Refresh the workflow history.", 410);
      return { ...receipt, result: JSON.parse(results.open(receipt.id, row.payload)) };
    });
  }
  return { request, receive: ingress.receive };
}

export async function workerWorkflows(app, store, fleet, models, catalog, config, github, { guard, available }) {
  const { queue, workflowSecret } = app;
  const results = box(app);
  const signature = (action, ref) => createHmac("sha256", config.workerSecret)
    .update(JSON.stringify(["carbon/workflow/v1", action, ref])).digest("hex");
  const enqueue = action => async work => {
    await guard();
    const ref = Object.fromEntries(Object.entries(work).sort(([a], [b]) => a.localeCompare(b)));
    const { workspace, member } = ref;
    const requestId = signature(action, ref);
    const result = await queue.enqueue({ workspace, member, action, requestId, keyId: "worker:" + requestId,
      expires: now() + 900, workflow: ref });
    if (["failed","expired"].includes(result.state)) await engines[action].expireQueued(ref);
  };
  const capabilities = { ...catalog, privateWorkflows: true, compute: true, checkoutReviews: true, automationEvents: true };
  const scheduler = await automations(store, fleet, capabilities, {
    models, url: config.url, authSecret: workflowSecret, enqueue: enqueue("automation"),
  });
  const reviewer = reviews(store, fleet, models, capabilities, github, config.encryptionSecret, { enqueue: enqueue("review") });
  const engines = { automation: scheduler, review: reviewer };

  async function ready({ action, workspace, workflow }) {
    if (!Object.hasOwn(engines, action) || await available(workspace)) return true;
    if (action === "review") return !await store.one("SELECT 1 FROM review_rounds WHERE id=? AND state='Queued'", workflow.id);
    const schedule = await store.one(`SELECT s.state AS schedule,m.state AS atom FROM schedules s
      LEFT JOIN machines m ON m.id=s.atom WHERE s.id=?`, workflow.schedule);
    return schedule?.schedule !== "Active" || schedule.atom === "running";
  }

  async function execute(claim) {
    const { workspace, member, action, requestId, keyId, workflow } = claim.job;
    await guard();
    await queue.validate(claim);
    if (action !== "workflow") {
      requireThat(Object.hasOwn(engines, action) && workflow.workspace === workspace && workflow.member === member &&
        requestId === signature(action, workflow) && keyId === "worker:" + requestId, "Invalid worker job.", 403);
      await engines[action].runQueued(workflow);
      await guard();
      return queue.finish(claim, { status: 200 });
    }
    const { session, action: command, data } = workflow;
    requireThat(commands.has(command) && keyId === issuer(workspace, member, session), "Invalid command.", 403);
    await store.atomic(async () => {
      const { w } = await authorize(app, workspace, member, session);
      const input = { ...data, requestId };
      const result = command === "reviewSettings" ? await reviewer.dispatch(w, member, input)
        : await scheduler.dispatch(command, w, { id: member }, input);
      await guard();
      await authorize(app, workspace, member, session);
      await store.run("INSERT INTO workflow_results VALUES(?,?,?)", claim.id, now() + 900,
        results.seal(claim.id, JSON.stringify(result ?? {})));
      await queue.finish(claim, { status: 200 });
    });
  }
  async function recover() {
    await scheduler.recover();
    await reviewer.recover();
  }
  async function maintain(saved) {
    await store.run("DELETE FROM workflow_results WHERE expires<=?", now());
    for (const engine of Object.values(engines)) {
      await guard();
      await engine.complete(saved);
      await guard();
      await engine.provision();
    }
  }
  return { execute, recover, maintain, ready };
}
