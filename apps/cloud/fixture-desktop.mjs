import { generateKeyPairSync, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { fixturePolar } from "./fixture-polar.mjs";
import { hostedApi } from "./splitApi.mjs";
import { deployment } from "./splitDeployment.mjs";
import { billingService } from "./splitProviders.mjs";
import { secret } from "./store.mjs";

async function reserve(port) {
  const server = createServer().listen(port, "127.0.0.1");
  await once(server, "listening");
  return { server, url: `http://127.0.0.1:${server.address().port}` };
}

export async function desktopFixture({ desktopOrigin, mail, port = 0 }) {
  const socket = process.env.CARBON_TEST_PG_SOCKET;
  if (!socket?.startsWith("/")) throw new Error("Use a disposable local Postgres socket.");
  const name = "desktop" + randomUUID().replaceAll("-", "");
  const roleName = role => `carbon_${name}_${role}`;
  const databaseUrl = role => `postgres:///${name}?host=${encodeURIComponent(socket)}` + (role ? `&user=${roleName(role)}` : "");
  const admin = new pg.Client({ database: "postgres", host: socket });
  const services = [], listeners = [], roles = [];
  await admin.connect();
  async function close() {
    try {
      for (const listener of listeners) if (listener.listening) listener.close();
      for (const service of services.reverse()) {
        service.server?.closeAllConnections();
        await service.close();
      }
      await admin.query(`DROP DATABASE IF EXISTS ${name}`);
      for (const role of roles) await admin.query(`DROP ROLE ${roleName(role)}`);
    } finally { await admin.end(); }
  }
  try {
    await admin.query("CREATE DATABASE " + name);
    for (const role of ["api","billing","worker"]) {
      await admin.query(`CREATE ROLE ${roleName(role)} LOGIN NOINHERIT`);
      roles.push(role);
    }
    const api = await reserve(port);
    listeners.push(api.server);
    const billing = await reserve(0);
    listeners.push(billing.server);
    const polar = fixturePolar(billing.url);
    const keys = generateKeyPairSync("ed25519");
    const publicKey = keys.publicKey.export({ format: "der", type: "spki" }).toString("base64");
    const privateKey = keys.privateKey.export({ format: "der", type: "pkcs8" }).toString("base64");
    const common = { profile: "isolated", deployment: name, url: api.url, billingUrl: billing.url,
      polar: { products: polar.products }, proofKeys: { publicKey } };
    const dispatchSecret = secret(), identitySecret = secret(), encryptionSecret = secret(), workerSecret = secret();
    const owner = await deployment({ ...common, role: "migrate", databaseUrl: databaseUrl(),
      dispatchSecret, identitySecret, encryptionSecret, workerSecret });
    services.push(owner);
    const payments = await billingService({ ...common, role: "billing", databaseUrl: databaseUrl("billing"),
      proofKeys: { publicKey, privateKey }, polar });
    services.push(payments);
    const apiConfig = { ...common, role: "api", databaseUrl: databaseUrl("api"), dispatchSecret,
      identitySecret, mail, desktopOrigin };
    const host = await hostedApi(apiConfig);
    services.push(host);
    for (const [service, reserved] of [[host, api], [payments, billing]]) {
      await new Promise(resolve => reserved.server.close(resolve));
      service.server.listen(Number(new URL(reserved.url).port), "127.0.0.1");
      await once(service.server, "listening");
    }
    return { url: api.url, billingUrl: billing.url, store: owner.store, encryptionSecret, apiConfig,
      workerConfig: { ...common, databaseUrl: databaseUrl("worker"), role: "worker", dispatchSecret, workerSecret, encryptionSecret },
      close };
  } catch (error) {
    await close();
    throw error;
  }
}

if (import.meta.main) {
  process.umask(0o077);
  const dir = await mkdtemp(join(tmpdir(), "carbon-test-mail-"));
  try {
    const desktopOrigin = process.env.DESKTOP_ORIGIN ?? "http://127.0.0.1:1420";
    const port = Number(process.env.PORT ?? 4719);
    const mailbox = join(dir, "latest");
    const fixture = await desktopFixture({ desktopOrigin, port,
      mail: ({ code }) => writeFile(mailbox, code, { mode: 0o600 }) });
    console.log(`Test API: ${fixture.url}\nPrivate test mailbox: ${mailbox}\nPress Ctrl+C to remove the fixture.`);
    await new Promise(resolve => {
      process.once("SIGINT", resolve);
      process.once("SIGTERM", resolve);
    });
    await fixture.close();
  } finally { await rm(dir, { recursive: true, force: true }); }
}
