import { randomUUID } from "node:crypto";
import { field, requireThat, sizes, Refusal } from "./plans.mjs";
import { agents } from "./connections.mjs";
import { now } from "./store.mjs";

export function machines(store, driver, models) {
  const { one, all, run, atomic, allowed } = store;
  const busy = new Set();

  function project(workspace, uid, id) {
    const p = one("SELECT * FROM projects WHERE id=? AND workspace=?", id, workspace);
    requireThat(p && allowed(p, uid), "You don’t have access to this project.", 403);
    return p;
  }
  function access(workspace, uid, id, ownerOnly = false) {
    const w = store.access(workspace, uid);
    store.paid(w);
    const m = one("SELECT * FROM machines WHERE workspace=? AND id=?", workspace, id);
    requireThat(m && allowed(m, uid) && (!ownerOnly || m.creator === uid), "You don’t have access to this machine.", 403);
    if (m.creator !== uid) store.access(workspace, m.creator);
    if (m.project) {
      const p = project(workspace, uid, m.project);
      requireThat(allowed(p, m.creator), "The machine owner lost project access.", 403);
    }
    return m;
  }
  function create(w, uid, data) {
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
    const repo = data.project ? project(w.id, uid, field(data.project, "project")) : null;
    run(`INSERT INTO machines(id,workspace,creator,name,project,kind,size,weight,state,created,audience,harness,modelProvider)
      VALUES(?,?,?,?,?,?,?,?,'stopped',?,'private',?,?)`, id, w.id, uid, name, repo?.id ?? null, kind, size.id, size.weight, now(), harness, modelProvider);
    return id;
  }
  function reserve(w, m) {
    const plan = store.paid(w);
    const at = now();
    const left = plan.minutes * 60 - store.allowance(w).reserved;
    const duration = Math.min(1800, w.expires - at, Math.floor(left / m.weight));
    requireThat(duration >= 60, "Less than one minute available. Stop another machine or wait for renewal.", 402);
    const deadline = at + duration;
    run("INSERT INTO usage(machine,workspace,period,started,end,weight) VALUES(?,?,?,?,?,?)",
      m.id, w.id, w.period, at, deadline, m.weight);
    run("UPDATE machines SET state='starting',deadline=? WHERE id=?", deadline, m.id);
    return deadline;
  }
  function release(id) {
    atomic(() => {
      run("UPDATE usage SET end=? WHERE machine=? AND end>?", now(), id, now());
      run("UPDATE machines SET state='stopped',deadline=NULL WHERE id=?", id);
    });
  }
  async function stop(m, remove = false) {
    run("UPDATE machines SET state=? WHERE id=?", remove ? "deleting" : "stopping", m.id);
    if (m.provider || m.state === "starting" || m.state === "deleting") await driver.stop(m, remove);
    release(m.id);
    if (remove) {
      run("DELETE FROM grants WHERE resource=?", m.id);
      run("UPDATE machines SET state='deleted',provider=NULL,session=NULL,name='' WHERE id=?", m.id);
    }
  }
  async function exclusive(id, fn) {
    requireThat(!busy.has(id), "The machine is busy. Try again shortly.", 409);
    busy.add(id);
    try { return await fn(); } finally { busy.delete(id); }
  }
  async function start(w, uid, data, fresh) {
    const { m, deadline } = atomic(() => {
      const id = fresh ? create(w, uid, data) : field(data.id, "machine");
      const m = access(w.id, uid, id);
      requireThat(m.state === "stopped" && !busy.has(id), "Machine already started.", 409);
      if (driver.requiresModel) requireThat(models.read(m.creator, m.modelProvider), "The owner must connect this provider in Connections.", 409);
      if (fresh && m.kind === "task") m.prompt = data.name.trim();
      return { m, deadline: reserve(w, m) };
    });
    return exclusive(m.id, async () => {
      try {
        const repo = m.project ? project(w.id, uid, m.project).repo : null;
        const session = await driver.start(m, repo, deadline, () => models.read(m.creator, m.modelProvider), provider => {
          m.provider = provider;
          run("UPDATE machines SET provider=? WHERE id=?", provider, m.id);
        }, () => models.read(m.creator, "github"));
        access(w.id, uid, m.id);
        if (driver.requiresModel) requireThat(models.read(m.creator, m.modelProvider), "The provider was disconnected.", 409);
        requireThat(deadline > now(), "Machine setup timed out.", 502);
        run("UPDATE machines SET state='running',session=? WHERE id=?", session, m.id);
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
    const m = access(w.id, user.id, id, action === "delete");
    requireThat(m.state !== "deleted", "Machine deleted.", 404);
    if (action === "delete" || action === "stop") {
      return exclusive(id, () => stop(m, action === "delete"));
    }
    requireThat(m.state === "running" && m.deadline > now(), "Resume this machine first.", 409);
    const prompt = action === "send" ? field(data.prompt, "message", 16000) : null;
    requireThat(prompt || action === "read", "Unknown operation.");
    const result = await driver.chat(m, prompt ? `[${user.name}] ${prompt}` : null, data.task);
    const after = access(w.id, user.id, id);
    requireThat(after.state === "running" && after.deadline > now(), "The machine has stopped.", 409);
    return result;
  }
  async function sweep(shutdown = false) {
    const stopping = [];
    for (const m of all("SELECT * FROM machines WHERE state!='deleted'")) {
      const w = one("SELECT * FROM workspaces WHERE id=?", m.workspace);
      const plan = store.active(w);
      const entitled = plan && one("SELECT 1 FROM members WHERE workspace=? AND user=?", m.workspace, m.creator);
      if (!entitled) driver.forget?.(m.id);
      if (busy.has(m.id) || m.state === "stopped") continue;
      let keep = !shutdown && (!driver.requiresModel || models.read(m.creator, m.modelProvider)) && m.state === "running" && m.deadline > now() && entitled &&
        (driver.connected?.(m.id) ?? true) && store.allowance(w).reserved <= plan.minutes * 60;
      if (keep && m.project) {
        try { project(m.workspace, m.creator, m.project); }
        catch (e) { if (!(e instanceof Refusal)) throw e; keep = false; }
      }
      if (!keep) {
        stopping.push(exclusive(m.id, () => stop(m, m.state === "deleting" || !m.session))
          .catch(() => console.error("Machine cleanup will retry", m.id)));
      }
    }
    await Promise.all(stopping);
  }
  return { act, sweep };
}
