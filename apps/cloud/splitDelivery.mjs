import { credential } from "./artifactPolicy.mjs";
import { deliveries } from "./delivery.mjs";
import { field, now, Refusal, requireThat } from "./plans.mjs";

const commands = new Set(["deliveryStatus", "deliveryDiff", "deliveryPublish", "deliveryHold", "deliveryReply", "deliveryMerge"]);
const unavailable = "Use your own private GitHub task.";

export function hostedDelivery({ app, store, fleet, driver, models, activity, publisher, config, guard, shared, enqueue, paused, available }) {
  requireThat(config.delivery === true && typeof publisher === "function" && typeof enqueue === "function",
    "Hosted publication is unavailable.", 503);

  async function privateProject(m) {
    if (m.kind !== "task" || m.audience !== "private" || !m.project || await shared(m.id)) return;
    return store.one(`SELECT p.* FROM projects p LEFT JOIN project_details d ON d.project=p.id
      WHERE p.id=? AND p.workspace=? AND p.creator=? AND p.audience='private' AND COALESCE(d.archived,0)=0
      AND NOT EXISTS (SELECT 1 FROM schedule_runs WHERE machine=?)
      AND NOT EXISTS (SELECT 1 FROM review_rounds WHERE machine=?)`, m.project, m.workspace, m.creator, m.id, m.id);
  }
  async function access(id, workspace, uid, starting) {
    await guard();
    const w = await store.access(workspace, uid, true);
    store.paid(w);
    const m = await fleet.access(workspace, uid, id, true);
    const project = await privateProject(m);
    requireThat(project?.repo && m.creator === uid && (["running", "stopped"].includes(m.state) ||
      (starting && m.state === "starting")), unavailable, 403);
    return { w, m, project };
  }
  function checkFiles(files) {
    for (const { content, original } of files) for (const value of [content, original]) {
      requireThat(value === null || !credential.test(Buffer.from(value, "base64").toString()),
        "Remove credentials from the task changes.");
    }
  }
  async function resume(w, user, id, check) {
    let admitted = false;
    try {
      await fleet.apiResume(w, user, id, {
        admit() { admitted = true; return check(); }, check: () => check(true), release() {},
      });
      return true;
    } catch (error) {
      if (!admitted && error instanceof Refusal && error.status === 429) return false;
      throw error;
    }
  }
  function send(w, user, data, check) {
    requireThat(!credential.test(data.prompt), "Review the feedback for credentials first.", 409);
    return fleet.apiReply(w, user, data, {
      admit: () => check(), check: () => check(),
      async accept(m, chat) {
        await check();
        await app.chats.save(m, chat);
      },
    });
  }
  const engine = deliveries({
    store: { ...store, async run(...args) { await guard(); return store.run(...args); } },
    fleet, driver, models, activity, publisher, authSecret: config.encryptionSecret,
    hosted: { access, resume, send, checkFiles, paused, available },
  });
  async function checkout(m, repo, info) {
    if (typeof repo !== "string" || !/^[a-z0-9][a-z0-9-]*\/[a-z0-9_][a-z0-9._-]*$/i.test(repo) ||
      m.kind !== "task" || m.audience !== "private" || !m.project) return;
    await guard();
    const current = await fleet.access(m.workspace, m.creator, m.id, true);
    if ((await privateProject(current))?.repo !== repo) return;
    await engine.checkout(m, repo, info);
  }
  async function dispatch(action, w, user, data, check) {
    requireThat(commands.has(action) && typeof check === "function", "Invalid delivery command.", 403);
    for (const value of [data.title, data.testCommand, data.body]) {
      if (value != null) requireThat(typeof value === "string" && !credential.test(value), "Remove credentials before publishing.");
    }
    const id = field(data.id, "task");
    await check();
    try {
      const result = await engine.dispatch(action, w, user, { ...data, id }, check);
      await access(id, w.id, user.id);
      await check();
      for (const review of result.reviews) {
        if (credential.test(review.body)) review.body = "Review hidden because it may contain a credential.";
      }
      for (const item of result.checks) {
        if (credential.test(item.name)) item.name = "Check name hidden";
      }
      return result;
    } catch (error) {
      if (error instanceof Refusal && error.message.length <= 256 && !credential.test(error.message)) throw error;
      throw new Refusal(502, "Delivery could not be confirmed. Refresh the task before trying again.");
    }
  }
  let cursor;
  async function maintain() {
    await guard();
    const until = cursor?.until ?? now();
    const due = await store.all(`SELECT m.workspace,m.creator AS member,m.id,t.revision,t.due
      FROM task_delivery t JOIN machines m ON m.id=t.machine WHERE t.due<=? AND t.held=0
      AND m.state IN ('running','stopped') ${cursor ? "AND (t.due,m.id)>(?,?)" : ""}
      ORDER BY t.due,m.id LIMIT 10`, until, ...cursor ? [cursor.due, cursor.id] : []);
    const last = due.at(-1);
    cursor = due.length === 10 ? { until, due: last.due, id: last.id } : null;
    for (const row of due) {
      try { await enqueue(row); }
      catch { console.error("Could not enqueue a delivery check."); }
    }
  }
  async function claim({ workspace, member, id, revision, due }, delay) {
    await guard();
    return store.one(`UPDATE task_delivery SET due=? WHERE machine=? AND revision=? AND due=? AND due<=? AND held=0
      AND EXISTS (SELECT 1 FROM machines WHERE id=? AND workspace=? AND creator=?) RETURNING *`,
      now() + delay, id, revision, due, now(), id, workspace, member);
  }
  async function runQueued(ref) {
    const row = await claim(ref, 90);
    if (row) await engine.tick({ ...row, workspace: ref.workspace, creator: ref.member });
  }
  async function expireQueued(ref) {
    await claim(ref, 15);
  }
  return { checkout, dispatch, maintain, runQueued, expireQueued, pending: engine.pending };
}
