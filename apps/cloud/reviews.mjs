import { createCipheriv, createDecipheriv, hkdfSync, randomBytes, randomUUID } from "node:crypto";
import { now, field, requireThat, Refusal, canRun } from "./plans.mjs";
import { findingSchema, reviewFindings } from "./reviewFindings.mjs";
import { excludedCoverage, planReview, readFindings, reviewBody } from "./reviewPasses.mjs";

export const reviewSchema = `
  CREATE TABLE IF NOT EXISTS review_settings(
    project TEXT PRIMARY KEY REFERENCES projects ON DELETE CASCADE, config TEXT NOT NULL, version TEXT NOT NULL,
    due INTEGER NOT NULL, error TEXT
  );
  CREATE TABLE IF NOT EXISTS reviews(
    id TEXT PRIMARY KEY, project TEXT REFERENCES projects ON DELETE CASCADE, version TEXT NOT NULL, pr INTEGER NOT NULL,
    sha TEXT NOT NULL, started INTEGER NOT NULL, machine TEXT, state TEXT NOT NULL, url TEXT, UNIQUE(project,pr,sha)
  );
  CREATE TABLE IF NOT EXISTS review_rounds(
    id TEXT PRIMARY KEY, project TEXT NOT NULL REFERENCES projects ON DELETE CASCADE, version TEXT NOT NULL,
    pr INTEGER NOT NULL, sha TEXT NOT NULL, started INTEGER NOT NULL, machine TEXT, state TEXT NOT NULL, url TEXT,
    request TEXT, base_ref TEXT, base_sha TEXT, coverage TEXT, work TEXT, UNIQUE(project, request)
  );
  INSERT INTO review_rounds(id,project,version,pr,sha,started,machine,state,url)
    SELECT id,project,version,pr,sha,started,machine,
      CASE WHEN state IN ('Starting','Publishing','Reviewing') THEN 'Interrupted' ELSE state END,url
    FROM reviews WHERE project IS NOT NULL ON CONFLICT(id) DO NOTHING;
  CREATE INDEX IF NOT EXISTS round_history ON review_rounds(project,started);
  CREATE INDEX IF NOT EXISTS round_heads ON review_rounds(project,pr,sha);
  ${findingSchema}`;

const modes = ["off", "manual", "once", "always"];
const modeOf = config => config.enabled ? config.mode ?? "always" : "off";
const shaPattern = /^[0-9a-f]{40}$/;
const active = "('Queued','Starting','Reviewing','Sending','Publishing')";

function roundData(secret) {
  const key = hkdfSync("sha256", secret, "", "carbon/review-round/v1", 32);
  function seal(id, work) {
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(Buffer.from(id));
    const encrypted = Buffer.concat([cipher.update(JSON.stringify(work)), cipher.final()]);
    return Buffer.concat([nonce, cipher.getAuthTag(), encrypted]).toString("base64");
  }
  function open(job) {
    const data = Buffer.from(job.work, "base64");
    const cipher = createDecipheriv("aes-256-gcm", key, data.subarray(0, 12));
    cipher.setAAD(Buffer.from(job.id));
    cipher.setAuthTag(data.subarray(12, 28));
    return JSON.parse(Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString());
  }
  return { seal, open };
}

export function matchesReview(pr, config) {
  const values = key => config[key].toLowerCase().split(",").map(s => s.trim()).filter(Boolean);
  return !pr.draft && pr.state === "open" && !pr.user?.login?.endsWith("[bot]") &&
    (!config.base || config.base === pr.base.ref) &&
    !values("authors").includes(pr.user.login.toLowerCase()) &&
    !pr.labels.some(l => values("labels").includes(l.name.toLowerCase())) &&
    !values("ignore").some(s => pr.title.toLowerCase().includes(s));
}

export function reviews(store, fleet, models, catalog, github = fetch, authSecret, { enqueue } = {}) {
  const { one, all, run } = store;
  const exact = catalog.checkoutReviews === true;
  const privateOnly = catalog.privateWorkflows === true;
  requireThat(!privateOnly || (exact && authSecret && typeof enqueue === "function"), "Private review worker unavailable.", 503);
  const submit = enqueue ?? runQueued;
  const findings = authSecret && reviewFindings(store, authSecret);
  const work = authSecret && roundData(authSecret);
  const setupVersion = `COALESCE((SELECT MAX(version) FROM project_recipes WHERE project=p.id),0) AS "setupVersion"`;
  const setupChanged = "Project setup changed. Check the new setup and turn reviews back on.";
  const accountChanged = "Check your GitHub and model connections and save review settings again.";
  const rateChanged = "Review machine availability or cost changed. Check the rate and save review settings again.";
  const sizeFor = w => catalog.sizes.find(s => canRun(w.plan, s));
  const rateMatches = (size, config) => size && size.id === config.size && size.weight === config.weight;
  const stale = (p, config) => config.enabled && (config.expectedSetup ?? 0) !== p.setupVersion;
  async function connected(p, config) {
    if (!exact || !config.enabled) return true;
    const versions = await models.versions(p.creator);
    return config.repository && config.connection && versions.github === config.connection &&
      config.modelConnection && versions[config.provider] === config.modelConnection;
  }
  async function api(project, path, body) {
    requireThat(!privateOnly || !body, "Private reviews cannot publish to GitHub.", 403);
    const key = await models.read(project.creator, "github", project.connection);
    requireThat(key, "Connect GitHub first.", 409);
    try {
      const res = await github("https://api.github.com/repos/" + project.repo + path, {
        method: body ? "POST" : "GET", signal: AbortSignal.timeout(15000), redirect: "error",
        headers: { authorization: "Bearer " + key, "user-agent": "Carbon", accept: "application/vnd.github+json", "content-type": "application/json" },
        body: body && JSON.stringify(body),
      });
      if (body && res.status >= 500) throw new Refusal(504, "Publication unconfirmed");
      requireThat(res.ok, "GitHub refused access. Check repository and pull request permissions.", 409);
      return await res.json();
    } catch (error) {
      if (body && !(error instanceof Refusal)) throw new Refusal(504, "Publication unconfirmed");
      throw error;
    }
  }
  function checkPrivateRepo(p, repo) {
    requireThat(Number.isSafeInteger(repo?.id) && repo.id > 0 && repo.full_name?.toLowerCase() === p.repo.toLowerCase() &&
      !repo.disabled && repo.permissions?.pull !== false, "Check the GitHub repository and read access.", 403);
  }
  async function dispatch(w, uid, data) {
    const id = field(data.project, "project");
    const p = await one(`SELECT p.*,${setupVersion} FROM projects p WHERE workspace=? AND id=?`, w.id, id);
    requireThat(p?.creator === uid && p.repo, "Choose your own GitHub project.", 403);
    if (privateOnly) {
      requireThat(p.audience === "private", "Choose a private project.", 403);
      requireThat(data.publish === undefined || data.publish === false, "Private reviews cannot publish to GitHub.");
    }
    requireThat([data.enabled, data.run, data.finding].filter(v => v !== undefined).length <= 1, "Choose one review action.");
    if (data.finding !== undefined) {
      requireThat(findings && catalog.compute, "Review triage is unavailable.", 409);
      await findings.triage(id, field(data.finding, "finding"), data.status);
    }
    if (data.run !== undefined) {
      requireThat(Number.isSafeInteger(data.run) && data.run > 0, "Enter a pull request number.");
      const request = field(data.requestId, "request ID");
      const prior = await one("SELECT pr FROM review_rounds WHERE project=? AND request=?", id, request);
      requireThat(!prior || prior.pr === data.run, "This request already belongs to another PR.", 409);
      if (!prior) {
        const project = await one(projectSql + " WHERE p.id=?", id);
        const { config } = await context(project);
        if (privateOnly) await recheckRepository(project, config);
        const pr = await api(project, "/pulls/" + data.run);
        requireThat(pr.number === data.run && matchesReview(pr, config), "Choose an eligible open pull request.", 409);
        await claim(project, config, pr, request);
      }
    }
    if (data.enabled !== undefined) {
      const mode = data.enabled === true ? data.mode ?? (privateOnly ? undefined : "always") : "off";
      requireThat(modes.includes(mode) && (!privateOnly || data.enabled === (mode !== "off")), "Choose a review mode.");
      const enabled = mode !== "off";
      const config = { enabled, mode };
      if (enabled) {
        if (privateOnly) requireThat(catalog.compute, "Private reviews are unavailable.", 409);
        else requireThat(data.publish === true && catalog.compute, "Confirm automatic publishing on a compute-enabled workspace.");
        requireThat(exact || catalog.local !== false, "Update the private review worker first.", 409);
        requireThat(Number.isInteger(data.cap) && data.cap >= 1 && data.cap <= 50, "Choose a daily limit from 1 to 50.");
        const { harness, provider } = data;
        requireThat(Object.hasOwn(catalog.agents, harness) && catalog.agents[harness].includes(provider), "Choose a review agent.");
        requireThat(await models.read(uid, provider), "Connect the selected model first.", 409);
        requireThat((privateOnly ? data.expectedSetup : data.expectedSetup ?? 0) === p.setupVersion, setupChanged, 409);
        const threshold = data.threshold ?? "medium";
        requireThat(["high","medium","low"].includes(threshold), "Choose a severity threshold.");
        Object.assign(config, { cap: data.cap, harness, provider, expectedSetup: p.setupVersion, threshold, investigate: data.investigate === true });
        for (const k of ["base", "instructions", "authors", "labels", "ignore", "paths"]) {
          config[k] = data[k] ? field(data[k], k, k === "instructions" ? 1600 : 240) : "";
        }
        if (exact) {
          const versions = await models.versions(uid);
          const consent = data.consent;
          requireThat(consent && rateMatches(sizeFor(w), consent), rateChanged, 409);
          requireThat(consent.github && consent.github === versions.github &&
            consent.model && consent.model === versions[provider], accountChanged, 409);
          Object.assign(config, { connection: consent.github, modelConnection: consent.model, size: consent.size, weight: consent.weight });
          p.connection = config.connection;
        }
        const repo = await api(p, "");
        if (privateOnly) checkPrivateRepo(p, repo);
        else requireThat(repo.permissions?.push || repo.permissions?.admin, "GitHub write access required.", 403);
        if (exact) config.repository = repo.id;
      }
      await run(`INSERT INTO review_settings VALUES(?,?,?,0,NULL) ON CONFLICT(project) DO UPDATE SET
        config=excluded.config,version=excluded.version,due=0,error=NULL`, id, JSON.stringify(config), randomUUID());
    }
    const settings = await one(projectSql + " WHERE p.id=?", id);
    const config = JSON.parse(settings?.config ?? "{}");
    const paused = stale(settings, config) ? setupChanged : !await connected(settings, config) ? accountChanged :
      exact && config.enabled && !rateMatches(sizeFor(w), config) ? rateChanged : null;
    const history = await all(`SELECT id,pr,sha,state,url,started,coverage FROM review_rounds
      WHERE project=? ORDER BY started DESC,id DESC LIMIT 25`, id);
    const { connection, modelConnection, repository, ...visible } = config;
    return { ...visible, mode: paused ? "off" : modeOf(config), enabled: !paused && !!config.enabled,
      error: paused ?? settings?.error, findings: findings ? await findings.list(id) : [],
      history: history.map(row => ({ ...row, coverage: row.coverage ? JSON.parse(row.coverage) : undefined })) };
  }

  const projectSql = `SELECT p.*,s.config,s.version,s.due,s.error,d.archived,${setupVersion} FROM review_settings s
    JOIN projects p ON p.id=s.project LEFT JOIN project_details d ON d.project=p.id`;
  async function context(p) {
    requireThat(p, "Review settings changed.", 409);
    if (privateOnly) requireThat(p.audience === "private" && p.repo, "Choose a private GitHub project.", 403);
    const w = await store.access(p.workspace, p.creator);
    store.paid(w);
    const config = JSON.parse(p.config);
    requireThat(catalog.compute && (exact || catalog.local !== false) && !p.archived && config.enabled, "Reviews paused.", 409);
    if (stale(p, config)) {
      await run("UPDATE review_settings SET config=?,error=? WHERE project=? AND version=?",
        JSON.stringify({ ...config, enabled: false }), setupChanged, p.id, p.version);
      throw new Refusal(409, setupChanged);
    }
    requireThat(await connected(p, config), accountChanged, 409);
    requireThat(!exact || rateMatches(sizeFor(w), config), rateChanged, 409);
    p.connection = config.connection;
    return { w, config, user: { id: p.creator, name: "Carbon Review" } };
  }
  async function claim(p, config, pr, request = null) {
    if (privateOnly && pr.base?.repo) requireThat(pr.base.repo.id === config.repository, "Pull request repository changed.", 409);
    if (exact) requireThat(shaPattern.test(pr.head.sha) && shaPattern.test(pr.base?.sha) && pr.base.ref,
      "GitHub did not identify the review commits.", 409);
    return store.atomic(async () => {
      store.paid(await store.access(p.workspace, p.creator, false, true));
      requireThat(await one("SELECT 1 FROM review_settings WHERE project=? AND version=?", p.id, p.version), "Review settings changed.", 409);
      if (request) {
        const prior = await one("SELECT pr FROM review_rounds WHERE project=? AND request=?", p.id, request);
        requireThat(!prior || prior.pr === pr.number, "This request already belongs to another PR.", 409);
        if (prior) return null;
      }
      if (!request && await one(`SELECT 1 FROM review_rounds WHERE project=? AND pr=? AND (sha=? OR ?=1)
          AND (state!='Superseded' OR base_sha IS NULL OR base_sha=?) LIMIT 1`,
        p.id, pr.number, pr.head.sha, Number(modeOf(config) === "once"), pr.base?.sha ?? null)) return null;
      if (await one(`SELECT 1 FROM review_rounds WHERE project=? AND pr=? AND state IN ${active}`, p.id, pr.number)) {
        requireThat(!request, "A review is already running for that PR.", 409);
        return null;
      }
      const { count } = await one("SELECT count(*) AS count FROM review_rounds WHERE project=? AND started>=?",
        p.id, Math.floor(now() / 86400) * 86400);
      requireThat(Number(count) < config.cap, "Daily review limit reached. Try again after midnight UTC.", 409);
      const id = randomUUID();
      await run(`INSERT INTO review_rounds(id,project,version,pr,sha,started,state,request,base_ref,base_sha)
        VALUES(?,?,?,?,?,?,'Queued',?,?,?)`, id, p.id, p.version, pr.number, pr.head.sha, now(), request,
        pr.base?.ref ?? null, pr.base?.sha ?? null);
      return one("SELECT * FROM review_rounds WHERE id=?", id);
    });
  }
  async function scan(p) {
    const { config } = await context(p);
    if (privateOnly) await recheckRepository(p, config);
    for (let page = 1; page <= 10; page++) {
      const prs = await api(p, `/pulls?state=open&sort=updated&direction=desc&per_page=100&page=${page}`);
      for (const pr of prs) {
        if (!matchesReview(pr, config)) continue;
        const job = await claim(p, config, pr);
        if (job) return submit({ workspace: p.workspace, member: p.creator, project: job.project, id: job.id });
      }
      if (prs.length < 100) break;
    }
  }
  async function current(job) {
    const project = await one(projectSql + " WHERE p.id=? AND s.version=?", job.project, job.version);
    return { project, ...await context(project) };
  }
  async function head(job, p, config) {
    const pr = await api(p, "/pulls/" + job.pr);
    if (pr.head.sha !== job.sha || !matchesReview(pr, config) ||
      (privateOnly && pr.base?.repo && pr.base.repo.id !== config.repository) ||
      (exact && (pr.number !== job.pr || pr.base?.ref !== job.base_ref || pr.base?.sha !== job.base_sha))) {
      throw new Refusal(412, "Pull request changed.");
    }
    return pr;
  }
  async function recheckRepository(p, config) {
    const repo = await api(p, "");
    if (privateOnly) checkPrivateRepo(p, repo);
    requireThat(repo.id === config.repository && (privateOnly || repo.permissions?.push || repo.permissions?.admin),
      "GitHub repository access changed.", 403);
  }
  async function release(job) {
    if (!job.machine) return;
    try {
      if (exact) await fleet.discardReview(job.machine);
      else {
        const p = await one("SELECT workspace,creator FROM projects WHERE id=?", job.project);
        if (p) await fleet.finishTask(p.workspace, p.creator, job.machine);
      }
    } catch { console.error("Could not retire review machine", job.id); }
  }
  async function finish(job, state, link = null) {
    const coverage = job.coverage && JSON.parse(job.coverage);
    if (coverage && coverage.completed !== coverage.passes) coverage.incomplete = true;
    await run("UPDATE review_rounds SET state=?,url=?,work=NULL,coverage=? WHERE id=?",
      state, link, coverage ? JSON.stringify(coverage) : null, job.id);
    await release(job);
  }
  function failure(e) {
    if (!privateOnly && e.status === 504) return "Publication unconfirmed";
    return e.status === 412 ? "Superseded" : [402, 403, 409].includes(e.status) ? "Cancelled" : "Failed";
  }
  function takeQueued({ workspace, member, project, id }, state) {
    return one(`UPDATE review_rounds SET state=? WHERE id=? AND project=? AND state='Queued'
      AND EXISTS (SELECT 1 FROM projects p WHERE p.id=review_rounds.project AND p.workspace=? AND p.creator=?) RETURNING *`,
      state, id, project, workspace, member);
  }
  async function expireQueued(identity) {
    await takeQueued(identity, "Cancelled");
  }
  async function runQueued(identity) {
    const job = await takeQueued(identity, "Starting");
    if (!job) return;
    try {
      if (now() - job.started >= 3600) return finish(job, "Timed out");
      const { project: p, w, user, config } = await current(job);
      const size = sizeFor(w);
      requireThat(size, "No machine available.");
      if (exact) await recheckRepository(p, config);
      const files = [];
      for (let page = 1; page <= 30; page++) {
        const batch = await api(p, `/pulls/${job.pr}/files?per_page=100&page=${page}`);
        requireThat(Array.isArray(batch) && batch.length <= 100, "Invalid GitHub file list.");
        files.push(...batch);
        if (batch.length < 100) break;
      }
      const pr = await head(job, p, config);
      const paths = config.paths.split(",").map(s => s.trim()).filter(Boolean);
      const data = { kind: "task", project: p.id, expectedSetup: config.expectedSetup ?? 0,
        name: `Review ${p.repo} #${job.pr} at ${job.sha}`, size: size.id, harness: config.harness,
        modelProvider: config.provider, permissionMode: "dontAsk", audience: "private" };
      if (exact) {
        const spec = { repo: p.repo, pr: job.pr, sha: job.sha, baseRef: job.base_ref, baseSha: job.base_sha, paths,
          files: files.map(({ filename, status, previous_filename }) => ({ filename, status, previous_filename })),
          total: pr.changed_files ?? files.length };
        const excluded = excludedCoverage(spec);
        if (excluded) {
          job.coverage = JSON.stringify(excluded);
          return finish(job, "Skipped");
        }
        data.reviewSource = spec;
        data.linkMachine = async id => {
          const start = now();
          requireThat(start - job.started < 3600, "Review expired.", 409);
          const { count } = await one(`SELECT count(*) AS count FROM review_rounds WHERE project=? AND started>=? AND id<>?`,
            p.id, Math.floor(start / 86400) * 86400, job.id);
          requireThat(Number(count) < config.cap, "Daily review limit reached.", 409);
          job.machine = id;
          await run("UPDATE review_rounds SET machine=?,started=? WHERE id=?", id, start, job.id);
        };
        data.reviewPrompt = async checkout => {
          requireThat(checkout.sha === job.sha && checkout.baseSha === job.base_sha && shaPattern.test(checkout.mergeBase),
            "Checkout did not match the pull request.");
          const { passes, coverage } = planReview(spec, checkout, config);
          const remaining = new Set(coverage.skipped.map(s => s.path));
          for (const pass of passes.toReversed()) {
            pass.finishes = pass.paths.filter(path => !remaining.has(path)).length;
            for (const path of pass.paths) remaining.add(path);
          }
          job.coverage = JSON.stringify({ ...coverage, reviewed: 0 });
          if (!passes.length) throw new Refusal(422, "No reviewable files.");
          await current(job);
          if (privateOnly) await recheckRepository(p, config);
          await head(job, p, config);
          await run("UPDATE review_rounds SET coverage=?,work=? WHERE id=?", job.coverage,
            work.seal(job.id, { passes, issues: [] }), job.id);
          return passes[0].prompt;
        };
      } else {
        if (!files.some(f => f.patch && !paths.some(path => f.filename.startsWith(path)))) return finish(job, "Skipped");
        data.name += ". Simulate a sample review without running tools.";
      }
      await current(job);
      const { id } = await fleet.review(w, user, data);
      job.machine = id;
      requireThat(!exact || job.coverage, "No verified checkout.");
      await run("UPDATE review_rounds SET machine=?,state='Reviewing' WHERE id=?", id, job.id);
    } catch (e) {
      await finish(job, e.status === 422 ? "Skipped" : failure(e));
    }
  }
  async function completeRound(job) {
    let posted = false;
    let pending;
    try {
      const { project: p, w, user, config } = await current(job);
      const elapsed = now() - job.started;
      if (elapsed >= 3600) return finish(job, "Timed out");
      const chat = await (exact ? fleet.reviewTurn(w, user, job.machine) : fleet.act(w, user, "read", { id: job.machine }))
        .catch(error => { if (error.status === 503) return { working: true }; throw error; });
      if (chat.asks?.length) return finish(job, "Failed");
      if (chat.working || (!chat.lastTurn && elapsed < 1200)) return;
      const text = chat.messages.at(-1)?.role === "assistant" && chat.messages.at(-1).text?.trim();
      const coverage = job.coverage && JSON.parse(job.coverage);
      if (chat.lastTurn !== "success" || !text ||
        chat.messages.filter(m => m.role === "user").length !== (coverage?.completed ?? 0) + 1) return finish(job, "Failed");
      await head(job, p, config);
      const payload = { event: "COMMENT", commit_id: job.sha };
      let issues;
      if (exact) {
        const plan = work.open(job);
        const pass = plan.passes[coverage.completed];
        plan.issues.push(...readFindings(text, pass));
        coverage.completed++;
        coverage.reviewed += pass.finishes;
        job.coverage = JSON.stringify(coverage);
        const next = plan.passes[coverage.completed];
        if (next) {
          await current(job);
          const sending = await run(`UPDATE review_rounds SET state='Sending',coverage=?,work=? WHERE id=? AND state='Reviewing'`,
            job.coverage, work.seal(job.id, plan), job.id);
          if (!sending.changes) return;
          await fleet.reviewTurn(w, user, job.machine, next.prompt);
          await run("UPDATE review_rounds SET state='Reviewing' WHERE id=? AND state='Sending'", job.id);
          return;
        }
        await recheckRepository(p, config);
        issues = plan.issues;
      } else {
        payload.body = "Automated review by Carbon\n\n" + text.slice(0, 40000).replaceAll("@", "@\u200b");
      }
      if (privateOnly) {
        await head(job, p, config);
        const saved = await store.atomic(async () => {
          await current(job);
          const claimed = await run(`UPDATE review_rounds SET state='Completed',coverage=?,work=NULL
            WHERE id=? AND state='Reviewing'`, job.coverage, job.id);
          if (!claimed.changes) return false;
          await findings.prepare(p.id, job.pr, job.sha, issues, config);
          return true;
        });
        if (saved) await release(job);
        return;
      }
      await current(job);
      const claimed = await run("UPDATE review_rounds SET state='Publishing',coverage=? WHERE id=? AND state='Reviewing'", job.coverage, job.id);
      if (!claimed.changes) return;
      await head(job, p, config);
      await current(job);
      if (exact) {
        pending = await store.atomic(async () => {
          const comments = await findings.prepare(p.id, job.pr, job.sha, issues, config);
          await findings.published(p.id, job.pr, job.sha, comments, "pending");
          return comments;
        });
        payload.comments = pending;
        payload.body = reviewBody(coverage, issues, pending.length);
      }
      const review = await api(p, `/pulls/${job.pr}/reviews`, payload);
      posted = true;
      if (exact) await findings.published(p.id, job.pr, job.sha, payload.comments);
      await finish(job, catalog.local && !review.html_url ? "Simulated" : "Published", review.html_url);
    } catch (e) {
      if (pending && !posted && e.status !== 504) await findings.published(job.project, job.pr, job.sha, pending, "rejected");
      await finish(job, posted ? "Publication unconfirmed" : failure(e));
    }
  }
  let polling;
  function complete() {
    return polling ??= poll().finally(() => { polling = null; });
  }
  async function poll() {
    if (!catalog.compute) return;
    const jobs = await all("SELECT * FROM review_rounds WHERE state='Reviewing'");
    const results = await Promise.allSettled(jobs.map(completeRound));
    const failure = results.find(result => result.status === "rejected");
    if (failure) throw failure.reason;
  }
  let cursor;
  async function provision() {
    if (!catalog.compute) return;
    const until = cursor?.until ?? now();
    const queued = await all(`SELECT p.workspace,p.creator AS member,r.project,r.id,r.started FROM review_rounds r JOIN projects p ON p.id=r.project
      WHERE r.state='Queued' AND r.started<=? ${cursor ? "AND (r.started,r.id)>(?,?)" : ""}
      ORDER BY r.started,r.id LIMIT 10`, until, ...cursor ? [cursor.started, cursor.id] : []);
    const last = queued.at(-1);
    cursor = privateOnly && queued.length === 10 ? { until, started: last.started, id: last.id } : null;
    for (const { started, ...job } of queued) {
      try { await submit(job); }
      catch { console.error("Could not dispatch review round", job.id); }
    }
    for (const p of await all(projectSql + " WHERE s.due<=?", now())) {
      if (!["always","once"].includes(modeOf(JSON.parse(p.config))) || p.archived) continue;
      if (!(await run("UPDATE review_settings SET due=?,error=NULL WHERE project=? AND version=? AND due<=?", now() + 120, p.id, p.version, now())).changes) continue;
      try { await scan(p); }
      catch (e) { await run("UPDATE review_settings SET error=? WHERE project=? AND version=?", e instanceof Refusal ? e.message : "Could not check pull requests.", p.id, p.version); }
    }
  }
  async function tick() {
    await complete();
    await provision();
  }
  async function recover() {
    for (const job of await all("SELECT * FROM review_rounds WHERE state IN ('Starting','Sending','Publishing')")) {
      await finish(job, !privateOnly && job.state === "Publishing" ? "Publication unconfirmed" : "Interrupted");
    }
    if (exact) {
      const orphaned = await all(`SELECT id FROM machines m WHERE kind='review' AND state!='deleted'
        AND NOT EXISTS (SELECT 1 FROM review_rounds r WHERE r.machine=m.id AND r.state='Reviewing')`);
      for (const m of orphaned) await fleet.discardReview(m.id).catch(() => console.error("Review cleanup will retry", m.id));
    }
  }
  return { dispatch, tick, complete, provision, recover, runQueued, expireQueued };
}
