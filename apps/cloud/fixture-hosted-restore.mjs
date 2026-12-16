import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { database } from "./database.mjs";
import { deployment } from "./splitDeployment.mjs";
import { grantMonitor, login } from "./splitRoles.mjs";
import { now } from "./plans.mjs";

async function snapshot(store) {
  const tables = await store.all(`SELECT tablename AS name FROM pg_tables WHERE schemaname='public' ORDER BY tablename`);
  const summary = {};
  for (const { name } of tables) {
    assert.match(name, /^\w+$/);
    summary[name] = await store.one(`SELECT count(*)::int AS rows,md5(string_agg(item,',' ORDER BY item)) AS digest
      FROM (SELECT row_to_json(t)::text AS item FROM "${name}" t) records`);
  }
  summary.sequences = await store.all(`SELECT sequencename,last_value FROM pg_sequences
    WHERE schemaname='public' ORDER BY sequencename`);
  return summary;
}

export async function checkHostedRestore(f) {
  const host = process.env.CARBON_TEST_PG_SOCKET;
  const { deployment: name, url, proofKeys, organizationId, polar, previewDomain } = f.apiConfig;
  assert(host?.startsWith("/") && /^host[a-f0-9]{32}$/.test(name) && !process.env.BOAT_API_KEY);
  const restored = `${name}_copy`;
  const observer = login(name, "monitor");
  const config = { deployment: name, url, proofKeys, organizationId, polar, previewDomain,
    profile: "boat", delivery: true, role: "monitor" };
  const copy = role => f.db(role).replace(`/${name}?`, `/${restored}?`);
  const dir = await mkdtemp("/tmp/carbon-restore-");
  const admin = database(null, f.db().replace(`/${name}?`, "/postgres?"));
  const env = { PATH: process.env.PATH, PGPORT: process.env.PGPORT ?? "5432" };
  try {
    await admin.run(`CREATE ROLE ${observer} LOGIN NOINHERIT`);
    await grantMonitor(f.owner.store, name);
    const live = await deployment({ ...config, databaseUrl: f.db("monitor") });
    try {
      const report = await live.report();
      assert.equal(report.alerts.missingInventory, 1);
      assert.equal(report.workerOnline, true);
    } finally { await live.close(); }
    await f.stop();
    const source = database(null, f.db());
    let before;
    try {
      assert.equal((await source.one("SELECT expires FROM split_runtime")).expires, 0);
      before = await snapshot(source);
      for (const table of ["split_chats","split_entitlements","task_delivery","hosted_preview_grants","hosted_handoffs","usage"]) {
        assert(before[table].rows > 0, table);
      }
    } finally { await source.close(); }
    const archive = `${dir}/backup`;
    execFileSync("pg_dump", ["-w","-h",host,"-Fc","-f",archive,name], { env });
    await admin.run(`CREATE DATABASE ${restored} TEMPLATE template0`);
    await admin.run(`REVOKE ALL ON DATABASE ${restored} FROM PUBLIC`);
    const roles = ["api","billing","setup","worker","monitor"];
    for (const role of roles) await admin.run(`GRANT CONNECT ON DATABASE ${restored} TO ${login(name, role)}`);
    execFileSync("pg_restore", ["-w","-h",host,"--exit-on-error","--single-transaction","--no-owner","-d",restored,archive], { env });
    const target = database(null, copy());
    try {
      assert.deepEqual(await snapshot(target), before);
      for (const role of roles) {
        const candidate = await deployment({ ...(role === "monitor" ? config : f[`${role}Config`]), databaseUrl: copy(role) });
        await candidate.close();
      }
      const db = copy("monitor");
      await assert.rejects(deployment({ ...config, databaseUrl: db, previewDomain: "other.site.test" }), /configuration mismatch/);
      const reader = database(null, db);
      try {
        await assert.rejects(reader.one("SELECT data FROM task_delivery"), { code: "42501" });
        await assert.rejects(reader.one("SELECT recipient FROM hosted_handoffs"), { code: "42501" });
      } finally { await reader.close(); }
      const monitor = await deployment({ ...config, databaseUrl: db });
      try {
        const report = await monitor.report();
        assert.equal(report.alerts.workerOffline, 1);
        assert.equal(report.queue.queued, 1);
        assert.deepEqual(await snapshot(target), before);
        await target.run("UPDATE task_delivery SET held=0,due=?", now() - 301);
        await target.run("UPDATE machines SET state='running',deadline=?", now() + 90000);
        const { alerts } = await monitor.report();
        assert.equal(alerts.overdueDeliveries, 1);
        assert.equal(alerts.proofDeadlineMismatch, 1);
      } finally { await monitor.close(); }
    } finally { await target.close(); }
  } finally {
    await rm(dir, { recursive: true, force: true });
    try {
      await admin.run(`DROP DATABASE IF EXISTS ${restored}`);
      const source = database(null, f.db());
      try { await source.run(`DROP OWNED BY ${observer}`); } finally { await source.close(); }
      await admin.run(`DROP ROLE ${observer}`);
    } finally { await admin.close(); }
  }
}
