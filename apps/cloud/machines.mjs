import { saveLabels } from "./tasks.mjs";
import { randomUUID } from "node:crypto";
import { field, requireThat, sizes, Refusal } from "./plans.mjs";
import { agents } from "./connections.mjs";
import { now } from "./store.mjs";
import { leases } from "./leases.mjs";
import { jobs } from "./jobs.mjs";
import { checkPort, handoff, pendingHandoff, reconcileHandoff } from "./machineTools.mjs";

export function machines(store, driver, models, configApi, { checkout, authSecret, clock = now, builds, pendingCompletion, tools, pauseDelivery, crewPins, removeCrew, activity, workerGuard, workerCapacity, onReserved }) {
  const { one, all, run, atomic, allowed } = store;
  const busy = new Map();
  const changingAccess = new Set();
  const testing = new Set();
  const lease = leases(store, driver, authSecret, clock, workerGuard);
  const work = jobs(store, driver, authSecret, clock, activity);
  const jobEnabled = !!driver.startJob && !driver.disabled && !driver.simulated;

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
    if (driver.requiresVerifiedLease && ["starting","running"].includes(m.state)) await lease.confirm(w, m, await lease.read(m.id));
    return m;
  }
  function credential(m, provider = m.modelProvider) {
    return async () => {
      const current = await access(m.workspace, m.creator, m.id);
      if (!["starting", "running"].includes(current.state) || current.deadline <= clock()) return null;
      if (m.project && await configApi.invalid(m.id)) return null;
      if (current.kind === "review") {
        const settings = await one(`SELECT s.config FROM review_rounds r JOIN review_settings s
          ON s.project=r.project AND s.version=r.version WHERE r.machine=? AND r.state IN ('Starting','Reviewing','Sending')`, m.id);
        if (!settings) return null;
        const config = JSON.parse(settings.config);
        return models.read(m.creator, provider, provider === "github" ? config.connection : config.modelConnection);
      }
      const pins = crewPins && ["task","atom"].includes(current.kind) ? await crewPins(m.id) : [];
      const apiPin = await one("SELECT model,github FROM api_pins WHERE machine=?", m.id);
      if (apiPin) pins.push(apiPin);
      if (pendingCompletion && (tools || workerCapacity) && current.kind !== "setup") {
        const event = await one(`SELECT e.approval FROM schedule_runs r JOIN schedule_events e ON e.id=r.id
          WHERE r.machine=? AND r.finished IS NULL AND r.state IN ('Starting','Sending','Running','Failed')`, m.id);
        if (event?.approval) pins.push(JSON.parse(event.approval));
      }
      if (pins.length) {
        const key = provider === "github" ? "github" : "model";
        const version = pins[0][key];
        if (!version || pins.some(pin => pin[key] !== version)) return null;
        return models.read(m.creator, provider, version);
      }
      return models.read(m.creator, provider);
    };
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
      VALUES(?,?,?,?,?,?,?,?,'stopped',?,?,?,?)`, id, w.id, uid, name, repo?.id ?? null, kind, size.id, size.weight, clock(), audience, harness, modelProvider);
    if (data.audience === "specific") await store.share(w, uid, id, "specific", data.users);
    await saveLabels(store, w.id, id, data.labels);
    return id;
  }
  async function stop(m, remove = false, reason = "Machine stopped. Resume to continue from disk.", kind = "stopped", actor) {
    await workerGuard?.();
    await run("UPDATE machines SET state=? WHERE id=?", remove ? "deleting" : "stopping", m.id);
    if (!remove && m.state === "running" && kind !== "halted") await activity?.beforeDisconnect(m);
    driver.forget?.(m.id);
    if (jobEnabled) await work.interrupt(m).catch(() => console.error("Could not interrupt job before stopping machine", m.id));
    async function remember(provider) {
      await workerGuard?.();
      const saved = await run(`UPDATE machines SET provider=? WHERE id=? AND state='deleting'
        AND (provider IS NULL OR provider=?)`, provider, m.id, provider);
      requireThat(saved.changes === 1, "Cannot record interrupted allocation.", 409);
    }
    const expired = m.provider || m.state === "starting" || m.state === "deleting" ? await driver.stop(m, remove, remember) : null;
    await atomic(async () => {
      await workerGuard?.();
      await lease.release(m, reason, remove, expired);
      if (!remove) {
        await run("UPDATE machines SET state='stopped',deadline=NULL WHERE id=?", m.id);
        if (m.state !== "stopped") await activity?.record(m.id, kind, { actor });
        return;
      }
      await one("SELECT id FROM workspaces WHERE id=?" + store.lock, m.workspace);
      await activity?.remove(m.id);
      await run("DELETE FROM api_pins WHERE machine=?", m.id);
      await run("UPDATE artifacts SET machine=NULL,shared=0,revision=revision+1 WHERE machine=?", m.id);
      await work.remove(m.id);
      if (tools) {
        await run("DELETE FROM port_previews WHERE machine=?", m.id);
        await run("DELETE FROM previous_sessions WHERE machine=?", m.id);
        await run("DELETE FROM pending_handoffs WHERE machine=?", m.id);
      }
      if (m.project) await configApi.remove(m);
      await run("DELETE FROM task_delivery WHERE machine=?", m.id);
      await run("DELETE FROM task_labels WHERE resource=?", m.id);
      await run("DELETE FROM grants WHERE resource=?", m.id);
      await run("UPDATE machines SET state='deleted',deadline=NULL,provider=NULL,session=NULL,name='' WHERE id=?", m.id);
      await removeCrew?.(m);
    });
  }
  async function exclusive(id, fn) {
    const previous = busy.get(id);
    const { promise, resolve } = Promise.withResolvers();
    busy.set(id, promise);
    try {
      if (previous) await previous;
      return await fn();
    } finally {
      if (busy.get(id) === promise) busy.delete(id);
      resolve();
    }
  }
  async function withStableAccess(id, fn) {
    requireThat(!changingAccess.has(id), "A handoff or access change is in progress. Try again after it finishes.", 409);
    changingAccess.add(id);
    try { return await fn(); }
    finally { changingAccess.delete(id); }
  }
  async function requireSettled(id) {
    requireThat(!tools || !await pendingHandoff(store, id), "Refresh the conversation to confirm the handoff first.", 409);
  }
  function finishTask(workspace, uid, id) {
    return exclusive(id, async () => {
      const m = await access(workspace, uid, id, true);
      if (m.state !== "running" || testing.has(id) || (await lease.read(id))?.awake > clock() || (jobEnabled && await work.active(id))) return;
      const live = await driver.pulse?.(m);
      if (!live?.working && !live?.waiting) await stop(m);
    });
  }
  function checkpoint(m, api) {
    const limit = clock() + 6 * 3600;
    return async () => {
      await api?.check();
      const current = await access(m.workspace, m.creator, m.id);
      requireThat(current.state === "starting" && m.deadline > clock() && clock() < limit, "Setup reservation expired.", 409);
      requireThat(!await configApi.invalid(m.id), "Environment changed during setup.", 409);
      if (driver.renew && m.deadline - clock() <= 300) await lease.renew(m);
      return m.deadline;
    };
  }
  async function provision(m, repo, api) {
    const save = async provider => {
      await workerGuard?.();
      const saved = await run("UPDATE machines SET provider=? WHERE id=?", provider, m.id);
      requireThat(saved.changes === 1, "Cannot save machine allocation.", 503);
      m.provider = provider;
    };
    if (m.config) m.config.checkpoint = checkpoint(m, api);
    const launch = async () => {
      await m.config?.checkpoint();
      if (m.session && crewPins) m.recoverCrew = (await crewPins(m.id)).length > 0;
      if (m.session) m.recoverApi = !!await one("SELECT 1 FROM api_pins WHERE machine=?", m.id);
      return driver.start(m, repo, m.deadline, credential(m), save, credential(m, "github"));
    };
    try { return await launch(); }
    catch (error) {
      if (!error.restoreFailed || !m.config?.buildId || !m.config.restore || m.session) throw error;
      await atomic(() => builds.retire("id=?", m.config.buildId));
      await m.config.log("Snapshot unavailable. Starting fresh.");
      await driver.stop(m, true);
      await save(null);
      m.config.restore = false;
      m.config.snapshot = null;
      await m.config.checkpoint();
      return launch();
    }
  }
  async function prepare(b, config) {
    const id = randomUUID();
    const { m, p } = await atomic(async () => {
      const w = await store.access(b.workspace, b.creator, false, true);
      const p = await project(w.id, b.creator, b.project);
      const size = (driver.sizes ?? sizes).find(s => s.id === b.size);
      requireThat(size && !await one("SELECT 1 FROM project_details WHERE project=? AND archived!=0", b.project), "Project or size unavailable.", 409);
      await run(`INSERT INTO machines(id,workspace,creator,name,project,kind,size,weight,state,created,audience,harness)
        VALUES(?,?,?,'Setup build',?,'setup',?,?,'stopped',?,'private',?)`, id, w.id, b.creator, p.id, size.id, size.weight, clock(), b.harness);
      const m = await access(w.id, b.creator, id);
      m.deadline = await lease.reserve(w, m);
      return { m, p };
    });
    return exclusive(id, async () => {
      m.config = config;
      m.branch = config.repositories[0].branch;
      m.state = "starting";
      try {
        await provision(m, p.repo);
        await config.checkpoint();
      } finally { await stop(m, true); }
    });
  }
  async function start(w, uid, data, fresh, review = false, automation, api) {
    const { m, deadline } = await atomic(async () => {
      w = await store.access(w.id, uid, false, true);
      if (!api || !fresh) await workerCapacity?.(w.id);
      const projectId = fresh ? data.project : (await access(w.id, uid, field(data.id, "machine"))).project;
      const projectRow = projectId ? await project(w.id, uid, field(projectId, "project")) : null;
      const details = projectRow && await one("SELECT * FROM project_details WHERE project=?", projectRow.id);
      requireThat(!details?.archived, "Restore this project before starting a machine.", 409);
      if (fresh && projectRow) {
        const { version } = await one("SELECT COALESCE(MAX(version),0) AS version FROM project_recipes WHERE project=?", projectRow.id);
        requireThat((data.expectedSetup ?? 0) === version, "Project setup changed. Review it before starting.", 409);
      }
      if (fresh && details) data = { ...data, size: data.size ?? details.size, branch: data.branch ?? details.branch };
      const id = fresh ? await create(w, uid, automation && data.scheduleName ? { ...data, name: data.scheduleName } : data) : field(data.id, "machine");
      const m = await access(w.id, uid, id);
      requireThat(m.kind !== "review", "Review machines are disposable.", 409);
      requireThat(m.state === "stopped" && !busy.has(id), "Machine already started.", 409);
      if (driver.requiresModel) requireThat(await models.read(m.creator, m.modelProvider), "The owner must connect this provider in Connections.", 409);
      if (fresh && m.kind === "task") {
        m.prompt = data.name.trim();
        if (!review && details?.instructions && projectRow.creator === uid) m.prompt = details.instructions + "\n\n" + m.prompt;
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
      if (review && data.reviewSource) {
        requireThat(driver.reviewCheckout && projectRow?.repo === data.reviewSource.repo && m.audience === "private",
          "Review checkout unavailable.", 409);
        m.kind = "review";
        m.reviewSource = data.reviewSource;
        m.reviewPrompt = data.reviewPrompt;
        await run("UPDATE machines SET kind='review' WHERE id=?", id);
        await data.linkMachine(id);
      }
      if (automation) await automation(id);
      await api?.admit(m, !fresh);
      return { m, deadline: await lease.reserve(w, m) };
    });
    onReserved?.(w.id);
    return exclusive(m.id, async () => {
      let initialPrompt;
      try {
        m.gatewayToken = lease.token(m.id);
        m.deadline = deadline;
        const p = m.project ? await project(w.id, uid, m.project) : null;
        const repo = p?.repo;
        if (p) {
          m.config = await configApi.boot(m, p, fresh, data, review);
          if (!fresh && (tools || workerGuard) && driver.previewPort) {
            m.config.restartPorts = (await all("SELECT port FROM port_previews WHERE machine=?", m.id)).map(row => row.port);
          }
          m.branch ||= m.config.repositories[0].branch || undefined;
        } else requireThat(!data.repositories?.length && !data.variables, "Choose a project for setup.");
        if (!review && fresh && repo && checkout && !(workerGuard && automation) && m.kind === "task" && m.audience === "private") {
          m.onCheckout = info => checkout(m, repo, info);
        }
        if (fresh && m.kind === "atom" && api) m.beforeInitialSend = () => api.check();
        if (fresh && (m.kind === "task" || m.kind === "review")) {
          m.beforeInitialSend = async session => {
            initialPrompt = await atomic(async () => {
              if (automation) await automation();
              await api?.check(true);
              const saved = await run("UPDATE machines SET session=? WHERE id=? AND state='starting'", session, m.id);
              requireThat(saved.changes, "Startup cancelled.", 409);
              return lease.journal(m.id, m.prompt, session);
            });
            m.session = session;
          };
        }
        if (!fresh && jobEnabled) m.beforeResume = async () => {
          await work.reconcile(m);
          delete m.beforeResume;
        };
        const session = await provision(m, repo, api);
        await m.beforeResume?.();
        if (!fresh) await lease.restoreQueue(m);
        await access(w.id, uid, m.id);
        if (driver.requiresModel) requireThat(await models.read(m.creator, m.modelProvider), "The provider was disconnected.", 409);
        requireThat(m.deadline > clock(), "Machine setup timed out.", 502);
        await atomic(async () => {
          await workerGuard?.();
          const completed = await run("UPDATE machines SET state='running',session=? WHERE id=? AND state='starting'", session, m.id);
          requireThat(completed.changes, "Startup cancelled.", 409);
          if (m.project) await configApi.ready(m);
          if (initialPrompt) await lease.accepted(initialPrompt);
          await lease.touch(m.id);
          await activity?.begin(m, session, fresh, uid);
          if (!fresh || m.kind === "atom") await api?.check(true);
          if (fresh) await api?.accept(m);
        });
        return { id: m.id };
      } catch (error) {
        const cancelled = (await one("SELECT state FROM machines WHERE id=?", m.id))?.state;
        await stop({ ...m, state: "starting" }, m.kind === "review" || cancelled === "deleting" || (fresh && !initialPrompt), cancelled === "stopping"
          ? "Startup cancelled. Resume when ready." : initialPrompt
          ? "First message unconfirmed. Resume and check the conversation before resending."
          : "Could not resume this machine. Check its connections and try again.");
        if (!fresh && api) await atomic(() => api.release(m.id));
        if (fresh && (automation || api) && !m.provider && !initialPrompt && cancelled === "starting" && [502,503,504].includes(error.status)) {
          await atomic(async () => {
            await run('UPDATE usage SET "end"=started WHERE machine=?', m.id);
            await api?.release(m.id);
          });
          error.beforeDispatch = true;
        }
        throw error;
      }
    });
  }
  async function act(w, user, action, data, internalReview = false, beforeSend, crewTurn, api) {
    requireThat(!driver.disabled, "Cloud machines are disabled in this preview.", 503);
    if (action === "create" || action === "resume") return start(w, user.id, data, action === "create");
    const id = field(data.id, "machine");
    const moving = ["handoffCapture", "handoffRestore", "handoffHistory"].includes(action);
    const jobAction = ["jobStart", "jobList", "jobCancel"].includes(action);
    const ownerOnly = moving || action === "machineInspect" || action === "artifactCapture" || jobAction || ["delete", "keepAwake", "pending", "dismissPending", "machineSetup", "taskVariable"].includes(action) ||
      (action === "control" && ["permission", "answer"].includes(data.op));
    if (action === "stop" || action === "delete") {
      const m = await access(w.id, user.id, id, ownerOnly);
      requireThat(m.kind !== "setup" && m.kind !== "review", "Machine unavailable.", 404);
      if (m.state === "starting") {
        const state = action === "delete" || !m.session ? "deleting" : "stopping";
        const cancelled = await run("UPDATE machines SET state=? WHERE id=? AND state='starting'", state, id);
        if (cancelled.changes) {
          driver.forget?.(id);
          return;
        }
      }
    }
    async function perform() {
      const m = await access(w.id, user.id, id, ownerOnly);
      requireThat(m.state !== "deleted" && m.kind !== "setup" && (m.kind === "review") === internalReview, "Machine unavailable.", 404);
      if (action === "delete" || action === "stop") return stop(m, action === "delete", undefined, "stopped", user.id);
      if (tools && !["read", "presence", "jobList", "pending", "machineSetup"].includes(action)) await requireSettled(id);
      if (action === "machineSetup" || action === "taskVariable") {
        requireThat(m.project, "Select a project machine.", 409);
        return action === "machineSetup" ? configApi.describe(m) : configApi.variable(m, data, stop);
      }
      const task = data.task == null ? m.session : field(data.task, "task");
      if (action === "pending") return lease.pending(id, task);
      if (action === "dismissPending") return lease.dismiss(id, data.promptId);
      if (jobAction) requireThat(jobEnabled, "Supervised jobs require a Boat machine.", 409);
      if (action === "jobList") return work.act(m, action, data);
      requireThat(m.state === "running" && m.deadline > clock(), "Resume this machine first.", 409);
      if (m.project) requireThat(!await configApi.invalid(id), "Environment changed. Resume the machine.", 409);
      if (action === "keepAwake") return lease.keepAwake(m, data.enabled);
      if (action === "presence") {
        requireThat(["interactive","preview"].includes(data.kind), "Choose an activity type.");
        return lease.touch(id);
      }
      let result;
      if (action === "artifactCapture") {
        requireThat(tools && driver.captureArtifact && m.project, "Choose a running project machine.", 403);
        result = await configApi.captureArtifact(m, data.path);
      } else if (action === "machineInspect") {
        requireThat(tools && driver.inspect && m.project, "Machine inspection unavailable.", 403);
        if (data.op === "browser") checkPort(data.port);
        result = await driver.inspect(m, data);
      } else if (moving) {
        requireThat(tools && m.project && !testing.has(id) && !await work.active(id) && !await pendingCompletion?.(id),
          "Use a private, idle project task without a running job, automation or review.", 409);
        result = await withStableAccess(id, () => handoff(store, driver, m, action, data, async () => {
          const current = await access(w.id, user.id, id, true);
          requireThat(current.audience === "private" && current.session === m.session &&
            current.state === "running" && current.deadline > clock(), "The task changed. Reopen handoff.", 409);
          await pauseDelivery?.(id);
        }, clock));
      } else if (jobAction) {
        const named = action === "jobStart" && data.name != null ? await configApi.named(m, data) : null;
        try { result = await work.act(m, action, named ?? data, named?.execute); }
        catch (error) {
          if (error.stopMachine) await stop(m, false, "Job outcome unknown. Review the machine before starting another job.");
          throw error;
        }
      } else if (action === "control") {
        requireThat(driver.control, "Conversation controls unavailable.", 409);
        result = await driver.control(m, data.task, data);
        if (["permission", "answer"].includes(data.op)) await activity?.record(id, "answered", { actor: user.id });
        if (data.op === "cancelQueued" || (data.op === "steerQueued" && result.queued && !result.queued.some(q => q.id === data.messageId)))
          await run("DELETE FROM pending_prompts WHERE machine=? AND queued=?", id, data.messageId);
      } else if (action === "send") {
        if (beforeSend) {
          const chat = await driver.chat(m);
          requireThat(m.kind === "atom" || (crewTurn && m.kind === "task"), "Choose an Atom.", 409);
          if (chat.working || chat.asks?.length) throw Object.assign(new Refusal(409, "Atom busy."), { beforeDispatch: true });
          await beforeSend();
        }
        const text = field(data.prompt, "message", 16000);
        requireThat(data.delivery === undefined || ["queue","steer"].includes(data.delivery), "Choose queue or steer.");
        const journal = () => lease.journal(id, text, task);
        const record = api ? await atomic(async () => {
          await api.admit(m);
          return journal();
        }) : await journal();
        if (api) m.beforeReply = api.check;
        result = await driver.chat(m, `[${user.name}] ${text}`, data.task, data.delivery);
        await atomic(async () => {
          await workerGuard?.();
          await lease.accepted(record, result.queuedId);
          if (!beforeSend) await activity?.record(id, result.queuedId ? "queued" : "message", { actor: api?.actor ?? user.id });
          await api?.accept(m, result);
        });
      } else {
        requireThat(action === "read", "Unknown operation.");
        requireThat(!driver.connected || driver.connected(id), "Reconnecting to the machine.", 503);
        try { result = await driver.chat(m, null, data.task, undefined, crewTurn); }
        catch (error) {
          if (driver.reconnect && error.status === 502) throw new Refusal(503, "Reconnecting to the machine.");
          throw error;
        }
      }
      const after = await access(w.id, user.id, id, ownerOnly);
      requireThat(after.state === "running" && after.deadline > clock(), "The machine has stopped.", 409);
      if (moving) requireThat(after.audience === "private", "The task is no longer private.", 403);
      if (action !== "read" && !(action === "machineInspect" && data.op === "read")) await lease.touch(id);
      return result;
    }
    if (tools && action === "read" && await pendingHandoff(store, id)) {
      return exclusive(id, async () => {
        const m = await access(w.id, user.id, id, true);
        const intent = await pendingHandoff(store, id);
        if (intent) await reconcileHandoff(store, driver, m, intent);
        return perform();
      });
    }
    return ["read", "jobList", "pending"].includes(action) ? perform() : exclusive(id, perform);
  }
  async function testTask(m, command) {
    testing.add(m.id);
    try {
      await lease.touch(m.id);
      return await driver.testTask(m, command);
    } finally {
      testing.delete(m.id);
      await lease.touch(m.id);
    }
  }
  async function inspect(m, shutdown) {
    const at = clock();
    const l = await lease.read(m.id);
    if (!l) return "Resume this machine to enable renewable reservations.";
    if ((l.extending ?? m.deadline) <= at) return "Reservation expired. Check the workspace allowance before resuming.";
    const w = await store.access(m.workspace, m.creator);
    await lease.confirm(w, m, l);
    if (m.project) await project(w.id, m.creator, m.project);
    if (m.project && await configApi.invalid(m.id)) return "Environment changed or expired. Resume to load the current variables.";
    if (w.period !== l.period || await lease.available(w, m) < 0) return "Workspace allowance changed or exhausted.";
    if (driver.requiresModel && !await models.read(m.creator, m.modelProvider)) return "Reconnect the model provider before resuming.";
    if (shutdown && !driver.reconnect) return "Service stopped. Resume to continue from disk.";
    const lost = driver.connected && !driver.connected(m.id);
    if (!lost && !shutdown && !l.extending && at - l.heartbeat < 15 && m.deadline - at > 180) return;
    if (driver.providerInfo && (lost || Math.floor(at / 60) !== Math.floor(l.heartbeat / 60) || m.deadline - at <= 180)) {
      const { state, deadline } = await driver.providerInfo(m);
      if (state === "stopped") return "Boat stopped the machine. Running commands may have been interrupted.";
      if (state === "running" && !l.extending && deadline < m.deadline - 5 && m.deadline - at > 180) {
        await driver.renew(m, m.deadline);
      }
    }
    if (l.extending) await lease.renew(m);
    m.gatewayToken = lease.token(m.id);
    if (lost) {
      if (!driver.reconnect) return "Machine connection lost.";
      await driver.reconnect(m, credential(m));
    }
    if (jobEnabled) await work.tick(m);
    const job = testing.has(m.id) || (jobEnabled && await work.active(m.id));
    let pulse;
    try { pulse = await driver.pulse?.(m) ?? {}; }
    catch (error) {
      if (lost || !driver.reconnect) throw error;
      await driver.reconnect(m, credential(m));
      pulse = await driver.pulse(m);
    }
    await workerGuard?.();
    if (pulse.working === false && !pulse.waiting && !pulse.queued?.length) {
      await run("DELETE FROM api_pins WHERE machine=?", m.id);
    }
    const pending = (!shutdown || workerGuard) && !pulse.working && !pulse.waiting && !job && await pendingCompletion?.(m.id);
    if (shutdown) {
      if (!pending && !job && !pulse.working && !pulse.waiting && !(l.awake > at)) return "Service stopped. Resume to continue from disk.";
      return;
    }
    if (pending && lost) l.activity = at;
    return lease.heartbeat(m, l, pulse, job, pending);
  }
  async function maintain(id, shutdown) {
    const m = await one("SELECT * FROM machines WHERE id=?", id);
    if (!m || m.state === "stopped" || m.state === "deleted") return;
    if (m.state !== "running") return stop(m, m.state === "deleting" || !m.session, "Machine setup or shutdown was interrupted.");
    let reason;
    try {
      reason = await inspect(m, shutdown);
    } catch (error) {
      if (error.stopMachine) reason = "A supervised job lost contact. Check its history before retrying.";
      else if (error instanceof Refusal && [402,403].includes(error.status)) reason = "Workspace or project access changed.";
      else reason = "Could not confirm the machine or its reservation. Check the work before resuming.";
    }
    if (reason) await stop(m, m.kind === "review", reason, shutdown ? "stopped" : reason.startsWith("Asleep") ? "asleep" : "halted");
  }
  async function sweep(shutdown = false, periodic = false, scope = {}) {
    const filters = ["workspace", "creator", "project", "modelProvider"].filter(key => scope[key] != null);
    const rows = await all(`SELECT id FROM machines WHERE state NOT IN ('stopped','deleted')${
      filters.map(key => ` AND "${key}"=?`).join("")}`, ...filters.map(key => scope[key]));
    await Promise.all(rows.map(({ id }) => {
      if (busy.has(id) && periodic) return;
      return exclusive(id, () => maintain(id, shutdown)).catch(() => console.error("Machine cleanup will retry", id));
    }));
  }
  async function discardStopped(workspace) {
    const machines = await all("SELECT * FROM machines WHERE workspace=? AND state!='deleted'", workspace);
    requireThat(machines.every(m => m.state === "stopped" && !busy.has(m.id)), "Wait for all machines to stop.", 409);
    for (const m of machines) await exclusive(m.id, () => stop(m, true));
  }
  async function discardStoppedMachine(workspace, id, provider) {
    requireThat(workerGuard && driver.verifyStopped && !busy.has(id), "Use the dedicated cleanup worker.", 409);
    return exclusive(id, () => atomic(async () => {
      const m = await one(`SELECT * FROM machines WHERE workspace=? AND id=? AND provider=?
        AND state='stopped' AND deadline IS NULL` + store.lock, workspace, id, provider);
      requireThat(m, "Confirm the stopped machine and disk.", 409);
      await stop(m, true);
    }));
  }
  return { act, sweep, testTask, finishTask, discardStopped, discardStoppedMachine, annotate: lease.annotate, jobEnabled, access, touch: lease.touch,
    requireSettled, exclusive,
    share: (w, uid, id, audience, users, changed) => withStableAccess(id, () => atomic(async () => {
      await store.access(w.id, uid, false, true);
      await requireSettled(id);
      await store.share(w, uid, id, audience, users);
      await changed?.(w.id, id);
    })),
    backgroundTask: (w, user, data, check) => start(w, user.id, data, true, false, check),
    apiCreate: (w, user, data, api) => start(w, user.id, data, true, false, undefined, api),
    apiResume: (w, user, id, api) => start(w, user.id, { id }, false, false, undefined, api),
    apiReply: (w, user, data, api) => act(w, user, "send", data, false, undefined, undefined, api),
    crewObserve: (w, user, id, turn) => act(w, user, "read", { id }, false, undefined, turn),
    crewSend: (w, user, data, check, turn) => act(w, user, "send", data, false, check, turn),
    crewRead: async (m, data, check) => {
      await exclusive(m.id, async () => {
        const { machine } = await check();
        requireThat(machine.state === "running" && machine.deadline > clock() && !await configApi.invalid(m.id),
          "Resume this machine first.", 409);
        await lease.touch(m.id);
      });
      return driver.reader(m, data);
    },
    automationSend: (w, user, data, check) => act(w, user, "send", data, false, check),
    reviewTurn: (w, user, id, prompt) => act(w, user, prompt ? "send" : "read", { id, prompt }, true),
    discardReview: id => exclusive(id, async () => {
      const m = await one("SELECT * FROM machines WHERE id=? AND kind='review' AND state!='deleted'", id);
      if (m) await stop(m, true);
    }),
    prepare, recipe: configApi.recipe, review: (w, user, data) => start(w, user.id, data, true, true) };
}
