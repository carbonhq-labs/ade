import { deployment, acquireWorker } from "./splitDeployment.mjs";
import { agents, connections } from "./connections.mjs";
import { projectConfig } from "./projectConfig.mjs";
import { recipes } from "./recipes.mjs";
import { setupBuilds } from "./setupBuilds.mjs";
import { environments } from "./environments.mjs";
import { machines } from "./machines.mjs";
import { taskActivity } from "./taskActivity.mjs";
import { taskApi } from "./taskApi.mjs";
import { now, Refusal, requireThat, sizes } from "./plans.mjs";
import { privateTaskDriver } from "./boat.mjs";

export async function privateWorker(config, driver) {
  requireThat(config.profile !== "boat" && driver?.simulated === true && driver.requiresModel && !driver.disabled,
    "Only simulated compute is enabled.", 503);
  return runWorker(config, () => driver);
}

export async function privateBoatWorker(config, transport) {
  requireThat(config.profile === "boat" && config.approveBoat === config.deployment && config.deployment,
    "Boat needs explicit approval for this deployment.", 503);
  return runWorker(config, guard => privateTaskDriver(guard, transport));
}

async function runWorker(config, connect) {
  requireThat(config.role === "worker" && !config.identitySecret && !config.polar?.api && !config.polar?.secret,
    "Keep sign-in and billing credentials off workers.", 503);
  const app = await deployment(config);
  const { store, queue } = app;
  const authSecret = config.encryptionSecret;
  let owner, driver;
  try {
    const hosted = config.profile === "boat" && !!config.organizationId;
    owner = await acquireWorker(store, hosted);
    driver = await connect(owner.guard);
    await owner.guard();
    const guarded = {
      ...store,
      async access(workspace, member, ...options) {
        await owner.guard();
        const w = await store.access(workspace, member, ...options);
        const { verifiedUntil } = await app.verify(w, member);
        if (config.profile === "boat") w.verifiedUntil = verifiedUntil;
        return w;
      },
    };
    const models = await connections(store, authSecret);
    const recipe = recipes(guarded, models, authSecret, driver.github);
    const builds = setupBuilds(guarded, driver, recipe, false);
    const environment = environments(guarded, projectConfig(guarded, authSecret), recipe, builds, driver);
    const activity = taskActivity(guarded, driver, true);
    const fleet = machines(guarded, driver, models, environment, { activity, authSecret, builds, workerGuard: owner.guard });
    const catalog = { apiAccess: true, agents: driver.simulated ? { claude_code: agents.claude_code } : agents,
      sizes: driver.sizes ?? sizes, local: !!driver.simulated };
    const api = taskApi(store, fleet, models, catalog, authSecret, {
      verify: app.verify, capacity: owner.capacity, chats: app.chats,
      async validate(claim) {
        await owner.guard();
        await queue.validate(claim);
      },
    });
    const running = new Map();
    const failure = Promise.withResolvers();
    let closing, polling, maintaining, renewing;
    function refreshChat(workspace, creator, id) {
      return fleet.exclusive(id, async () => {
        const m = await fleet.access(workspace, creator, id, true);
        if (m.state !== "running" || m.deadline <= Date.now() / 1000 || m.kind !== "task" ||
          m.audience !== "private" || !m.project) return;
        const chat = await driver.chat(m);
        await owner.guard();
        await app.chats.save(m, chat);
      });
    }
    async function processClaim(claim) {
      let outcome;
      try {
        const result = await api.execute(claim);
        outcome = { status: result.deduped ? 200 : claim.job.action === "create" ? 201 : 202, taskId: result.taskId };
      } catch (error) {
        outcome = { status: error instanceof Refusal ? error.status : 503 };
      }
      if (claim.job.desktop && outcome.taskId) {
        await refreshChat(claim.job.workspace, claim.job.member, outcome.taskId)
          .catch(() => console.error("Could not refresh a desktop conversation"));
      }
      await owner.guard();
      await queue.finish(claim, outcome);
    }
    async function poll() {
      while (!closing && running.size < 4) {
        await owner.guard();
        const claim = await queue.claim(owner.id);
        if (!claim) break;
        const work = processClaim(claim).catch(() => console.error("Dispatch result unconfirmed", claim.id))
          .finally(() => running.delete(claim));
        running.set(claim, work);
      }
    }
    async function renew() {
      await owner.renew();
      for (const claim of running.keys()) {
        try { await queue.validate(claim); }
        catch { if (running.has(claim)) console.error("Could not renew dispatch lease", claim.id); }
      }
    }
    async function maintain() {
      await owner.guard();
      await fleet.sweep(false, true);
      await owner.guard();
      await activity.tick();
      if (app.chats) {
        const tasks = await store.all(`SELECT id,workspace,creator FROM machines WHERE state='running'
          AND kind='task' AND audience='private' AND project IS NOT NULL`);
        const updates = await Promise.allSettled(tasks.map(row => refreshChat(row.workspace, row.creator, row.id)));
        if (updates.some(result => result.status === "rejected")) console.error("Could not refresh a desktop conversation");
      }
    }
    const heartbeat = setInterval(() => {
      renewing ??= renew().catch(() => {
        console.error("Worker lease renewal failed");
        failure.resolve();
      }).finally(() => { renewing = null; });
    }, 10_000);
    let timer, sweep;
    const tick = () => polling ??= poll().finally(() => { polling = null; });
    async function close() {
      clearInterval(timer);
      clearInterval(sweep);
      try {
        await Promise.allSettled([polling, maintaining]);
        await Promise.allSettled(running.values());
        if (await owner.held()) await fleet.sweep(true);
      } finally {
        clearInterval(heartbeat);
        await renewing;
        try { await driver.close?.(); }
        finally {
          try { await owner.release(); }
          finally { await store.close(); }
        }
      }
    }
    try {
      await owner.guard();
      await fleet.sweep(!driver.reconnect);
      await owner.guard();
      await activity.tick();
      if (hosted) {
        const ids = driver.sizes.filter(s => s.available).map(s => s.id);
        const published = await store.run("UPDATE split_runtime SET available_sizes=? WHERE id=1 AND owner=? AND expires>?",
          ids, owner.id, now());
        requireThat(published.changes, "Worker lease lost.", 503);
      }
    }
    catch (error) { clearInterval(heartbeat); throw error; }
    if (!config.manual) {
      timer = setInterval(() => tick().catch(() => console.error("Could not claim dispatch work")), 1000);
      sweep = setInterval(() => {
        maintaining ??= maintain().catch(() => console.error("Fleet check failed")).finally(() => { maintaining = null; });
      }, 5000);
    }
    const shutdown = () => closing ??= close();
    failure.promise.then(shutdown).catch(() => console.error("Worker shutdown failed"));
    return {
      async drain() {
        await tick();
        await Promise.all(running.values());
      },
      maintain, stats: app.stats, close: shutdown, failed: failure.promise,
    };
  } catch (error) {
    await driver?.close?.();
    await owner?.release();
    await store.close();
    throw error;
  }
}
