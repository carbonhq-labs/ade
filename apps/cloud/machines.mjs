import { saveLabels } from "./tasks.mjs";
import { randomUUID } from "node:crypto";
import { field, requireThat, sizes, canRun, Refusal } from "./plans.mjs";
import { agents } from "./connections.mjs";
import { now } from "./store.mjs";

export function machines(store, driver, models, configApi, checkout) {
  const { one, all, run, atomic, allowed } = store;
  const busy = new Set();

  async function project(workspace, uid, id) {
    const p = await one("SELECT * FROM projects WHERE id=? AND workspace=?", id, workspace);
    requireThat(p && await allowed(p, uid), "You don’t have access to this project.", 403);
    return p;
  }
  async function access(workspace, uid, id, ownerOnly = false) {
    const w = await store.access(workspace, uid);
    store.paid(w);
    const m = await one("SELECT * FROM machines WHERE workspace=? AND id=?", workspace, id);
    requireThat(m && await allowed(m, uid) && (!ownerOnly || m.creator === uid), "You don’t have access to this machine.", 403);
    if (m.creator !== uid) await store.access(workspace, m.creator);
    if (m.project) {
      const p = await project(workspace, uid, m.project);
      requireThat(await allowed(p, m.creator), "The machine owner lost project access.", 403);
    }
    return m;
  }
  async function create(w, uid, data) {
    const kind = data.kind;
    requireThat(kind === "atom" || kind === "task", "Choose a machine or an Atom.");
    const harness = data.harness ?? "claude_code";
    requireThat(typeof harness === "string" && Object.hasOwn(agents, harness) && (!driver.simulated || harness === "claude_code"), "Choose an agent.");
    const modelProvider = data.modelProvider ?? agents[harness][0];
    requireThat(agents[harness].includes(modelProvider), "Choose a supported provider.");
    const size = (driver.sizes ?? sizes).find(s => s.id === data.size);
    requireThat(size, "Choose a size.");
    const id = randomUUID();
    const name = field(data.name, "name", kind === "task" ? 16000 : 80).slice(0, 80);
    const repo = data.project ? await project(w.id, uid, field(data.project, "project")) : null;
    const audience = data.audience === "workspace" ? "workspace" : "private";
    await run(`INSERT INTO machines(id,workspace,creator,name,project,kind,size,weight,state,created,audience,harness,"modelProvider")
      VALUES(?,?,?,?,?,?,?,?,'stopped',?,?,?,?)`, id, w.id, uid, name, repo?.id ?? null, kind, size.id, size.weight, now(), audience, harness, modelProvider);
    if (data.audience === "specific") await store.share(w, uid, id, "specific", data.users);
    await saveLabels(store, w.id, id, data.labels);
    return id;
  }
  async function reserve(w, m) {
    const plan = store.paid(w);
    const size = (driver.sizes ?? sizes).find(s => s.id === m.size);
    requireThat(size && size.available !== false, "This size is unavailable on the current fleet.", 409);
    requireThat(canRun(plan.id, size), "Upgrade your plan for this size.", 402);
    const at = now();
    const left = plan.minutes * 60 - (await store.allowance(w)).reserved;
    const duration = Math.min(1800, w.expires - at, Math.floor(left / m.weight));
    requireThat(duration >= 60, "Less than one minute available. Stop another machine or wait for renewal.", 402);
    const deadline = at + duration;
    await run(`INSERT INTO usage(machine,workspace,period,started,"end",weight) VALUES(?,?,?,?,?,?)`,
      m.id, w.id, w.period, at, deadline, m.weight);
    await run("UPDATE machines SET state='starting',deadline=? WHERE id=?", deadline, m.id);
    return deadline;
  }
  async function release(id) {
    await atomic(async () => {
      await run(`UPDATE usage SET "end"=? WHERE machine=? AND "end">?`, now(), id, now());
      await run("UPDATE machines SET state='stopped',deadline=NULL WHERE id=?", id);
    });
  }
  async function stop(m, remove = false) {
    await run("UPDATE machines SET state=? WHERE id=?", remove ? "deleting" : "stopping", m.id);
    if (m.provider || m.state === "starting" || m.state === "deleting") await driver.stop(m, remove);
    await release(m.id);
    if (remove) await atomic(async () => {
      await run("DELETE FROM task_delivery WHERE machine=?", m.id);
      await run("DELETE FROM task_labels WHERE resource=?", m.id);
      await run("DELETE FROM grants WHERE resource=?", m.id);
      await run("UPDATE machines SET state='deleted',provider=NULL,session=NULL,name='' WHERE id=?", m.id);
    });
  }
  async function exclusive(id, fn) {
    requireThat(!busy.has(id), "The machine is busy. Try again shortly.", 409);
    busy.add(id);
    try { return await fn(); } finally { busy.delete(id); }
  }
  async function start(w, uid, data, fresh) {
    const { m, deadline } = await atomic(async () => {
      w = await store.access(w.id, uid, false, true);
      const projectId = fresh ? data.project : (await access(w.id, uid, field(data.id, "machine"))).project;
      const projectRow = projectId ? await project(w.id, uid, field(projectId, "project")) : null;
      const details = projectRow && await one("SELECT * FROM project_details WHERE project=?", projectRow.id);
      requireThat(!details?.archived, "Restore this project before starting a machine.", 409);
      if (fresh && details) data = { ...data, size: data.size ?? details.size, branch: data.branch ?? details.branch };
      const id = fresh ? await create(w, uid, data) : field(data.id, "machine");
      const m = await access(w.id, uid, id);
      requireThat(m.state === "stopped" && !busy.has(id), "Machine already started.", 409);
      if (driver.requiresModel) requireThat(await models.read(m.creator, m.modelProvider), "The owner must connect this provider in Connections.", 409);
      if (fresh && m.kind === "task") {
        m.prompt = data.name.trim();
        if (details?.instructions && projectRow.creator === uid) m.prompt = details.instructions + "\n\n" + m.prompt;
        if (data.branch) {
          m.branch = field(data.branch, "branch", 240);
          requireThat(m.project && /^[^./-][^\s~^:?*\[\\]*$/.test(m.branch) && !m.branch.includes(".."), "Choose a pushed branch.");
        }
        if (data.model) m.model = field(data.model, "model", 256);
        requireThat(!data.effort || ["low","medium","high","xhigh","max","ultra"].includes(data.effort), "Choose an effort.");
        requireThat(!data.permissionMode || ["manual","plan","auto","dontAsk","bypassPermissions"].includes(data.permissionMode), "Choose a permission mode.");
        m.effort = data.effort;
        m.fast = data.fast === true;
        m.permissionMode = data.permissionMode;
      }
      return { m, deadline: await reserve(w, m) };
    });
    return exclusive(m.id, async () => {
      try {
        const repo = m.project ? (await project(w.id, uid, m.project)).repo : null;
        if (fresh && m.project && m.kind === "task") m.config = await configApi.resolve(m);
        if (fresh && repo && checkout && m.kind === "task" && m.audience === "private") {
          m.onCheckout = info => checkout(m, repo, info);
        }
        const session = await driver.start(m, repo, deadline, () => models.read(m.creator, m.modelProvider), async provider => {
          m.provider = provider;
          await run("UPDATE machines SET provider=? WHERE id=?", provider, m.id);
        }, () => models.read(m.creator, "github"));
        await access(w.id, uid, m.id);
        if (driver.requiresModel) requireThat(await models.read(m.creator, m.modelProvider), "The provider was disconnected.", 409);
        requireThat(deadline > now(), "Machine setup timed out.", 502);
        await run("UPDATE machines SET state='running',session=? WHERE id=?", session, m.id);
        return { id: m.id };
      } catch (error) {
        driver.forget?.(m.id);
        await stop({ ...m, state: "starting" }, fresh);
        throw error;
      }
    });
  }
  async function act(w, user, action, data) {
    if (action === "create" || action === "resume") return start(w, user.id, data, action === "create");
    const id = field(data.id, "machine");
    const m = await access(w.id, user.id, id, action === "delete");
    requireThat(m.state !== "deleted", "Machine deleted.", 404);
    if (action === "delete" || action === "stop") {
      return exclusive(id, () => stop(m, action === "delete"));
    }
    requireThat(m.state === "running" && m.deadline > now(), "Resume this machine first.", 409);
    const prompt = action === "send" ? field(data.prompt, "message", 16000) : null;
    requireThat(prompt || action === "read", "Unknown operation.");
    const result = await driver.chat(m, prompt ? `[${user.name}] ${prompt}` : null, data.task);
    const after = await access(w.id, user.id, id);
    requireThat(after.state === "running" && after.deadline > now(), "The machine has stopped.", 409);
    return result;
  }
  async function sweep(shutdown = false) {
    const stopping = [];
    for (const m of await all("SELECT * FROM machines WHERE state!='deleted'")) {
      const w = await one("SELECT * FROM workspaces WHERE id=?", m.workspace);
      const plan = store.active(w);
      const entitled = plan && await one(`SELECT 1 FROM members WHERE workspace=? AND "user"=?`, m.workspace, m.creator);
      if (!entitled) driver.forget?.(m.id);
      if (busy.has(m.id) || m.state === "stopped") continue;
      let keep = !shutdown && (!driver.requiresModel || await models.read(m.creator, m.modelProvider)) && m.state === "running" && m.deadline > now() && entitled &&
        (driver.connected?.(m.id) ?? true) && (await store.allowance(w)).reserved <= plan.minutes * 60;
      if (keep && m.project) {
        try { await project(m.workspace, m.creator, m.project); }
        catch (e) { if (!(e instanceof Refusal)) throw e; keep = false; }
      }
      if (!keep) {
        stopping.push(exclusive(m.id, () => stop(m, m.state === "deleting" || !m.session))
          .catch(() => console.error("Machine cleanup will retry", m.id)));
      }
    }
    await Promise.all(stopping);
  }
  async function discardStopped(workspace) {
    const machines = await all("SELECT * FROM machines WHERE workspace=? AND state!='deleted'", workspace);
    requireThat(machines.every(m => m.state === "stopped" && !busy.has(m.id)), "Wait for all machines to stop.", 409);
    for (const m of machines) await exclusive(m.id, () => stop(m, true));
  }
  return { act, sweep, discardStopped };
}
