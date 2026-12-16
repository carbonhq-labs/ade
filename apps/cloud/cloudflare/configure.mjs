import { createHash, createPublicKey } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import { polarId } from "../billing.mjs";
import { checkPreviewDomain } from "../splitPreviews.mjs";

const services = { API: "boat-api", SETUP: "boat-setup", BILLING: "boat-billing", PREVIEW: "boat-worker" };
const common = {
  compatibility_date: "2026-11-25",
  workers_dev: false,
  preview_urls: false,
  observability: { enabled: false },
};

export function configurations(shared, { context, build }) {
  const { CARBON_SPLIT_NAME: name, CARBON_SPLIT_URL: url, CARBON_BOAT_PREVIEW_DOMAIN: previewDomain,
    CARBON_BOAT_PROOF_PUBLIC_KEY: key, CARBON_BOAT_POLAR_ORGANIZATION: org } = shared;
  const ids = ["PLUS", "PRO", "MAX"].map(plan => shared[`CARBON_BOAT_${plan}_PRODUCT`]);
  if (!/^[a-f0-9]{64}$/.test(build) || !context || Object.keys(shared).length !== 10 || Object.values(shared).some(v => typeof v !== "string") ||
      shared.CARBON_SPLIT_PROFILE !== "boat" || name === "replace-me" ||
      shared.CARBON_BOAT_DELIVERY !== "1" || !/^[a-z0-9][a-z0-9-]{2,44}$/.test(name ?? "") ||
      !polarId(org) || !ids.every(polarId) || new Set(ids).size !== 3 || !key || !previewDomain || !url) {
    throw new Error("Use only the ten public hosted v7 settings. Keep credentials and approvals separate.");
  }
  checkPreviewDomain({ url, previewDomain });
  const origin = new URL(url);
  if (origin.port || !/^[a-z0-9.-]+\.[a-z]{2,63}$/.test(origin.hostname)) throw new Error("Check the API hostname.");
  const publicKey = createPublicKey({ type: "spki", format: "der", key: Buffer.from(key, "base64") });
  if (publicKey.asymmetricKeyType !== "ed25519" || publicKey.export({ type: "spki", format: "der" }).toString("base64") !== key) {
    throw new Error("Use the canonical public Ed25519 verification key.");
  }
  const prefix = `carbon-${name}`;
  const service = role => `${prefix}-${role.slice(5)}`;
  const ratelimits = Object.entries({ AUTH_LIMIT: 12, API_LIMIT: 1200, PREVIEW_LIMIT: 2400 }).map(([binding, limit]) => ({
    name: binding,
    namespace_id: String(createHash("sha256").update(`${prefix}:${binding}`).digest().readUInt32BE(0) >>> 1),
    simple: { limit, period: 60 },
  }));
  const configs = {
    edge: {
      ...common,
      name: `${prefix}-edge`,
      main: "../../cloudflare/edge.mjs",
      vars: { DEPLOYMENT: name, API_ORIGIN: url, PREVIEW_DOMAIN: previewDomain },
      services: Object.entries(services).map(([binding, role]) => ({
        binding, service: service(role), entrypoint: "PrivateRole",
      })),
      ratelimits,
    },
  };
  for (const role of Object.values(services)) {
    const worker = role === "boat-worker";
    configs[role] = {
      ...common,
      name: service(role),
      main: "../../cloudflare/role.mjs",
      vars: { ROLE: role, SHARED: shared, BUILD: build },
      durable_objects: { bindings: [{ name: "SLOT", class_name: "RoleContainer" }] },
      migrations: [{ tag: "v1", new_sqlite_classes: ["RoleContainer"] }],
      containers: [{
        class_name: "RoleContainer",
        image: `../../cloudflare/image/${worker ? "Worker." : ""}Dockerfile`,
        image_build_context: context,
        instance_type: "basic",
        max_instances: 1,
        constraints: { jurisdiction: "eu" },
        observability: { enabled: false, logs: { enabled: false } },
      }],
      ...worker || role === "boat-billing" ? { triggers: { crons: ["* * * * *"] } } : {},
    };
  }
  return configs;
}

export function betaConfigurations(shared, image) {
  const configs = configurations(shared, image);
  configs["boat-worker"].services = [{ binding: "PLAN_ALERT", service: configs["boat-api"].name, entrypoint: "BoatPlanAlert" }];
  for (const config of Object.values(configs)) {
    config.vars.INVITE_ONLY = true;
    delete config.triggers;
  }
  return configs;
}

export async function buildContext(dir) {
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const rules = await readFile(new URL("image/Dockerfile.dockerignore", import.meta.url), "utf8");
  const [deny, ...files] = rules.trim().split("\n");
  if (deny !== "**" || !files.length || files.some(line => !/^![\w@./-]+$/.test(line) || line.includes(".."))) {
    throw new Error("Expected an explicit Docker context allowlist.");
  }
  const context = await mkdtemp(join(dir, "context-"));
  const digest = createHash("sha256");
  for (const file of ["Dockerfile", "Worker.Dockerfile"]) {
    digest.update(await readFile(new URL(`image/${file}`, import.meta.url)));
  }
  for (const rule of files) {
    const source = rule.slice(1);
    if (source === "carbon-build") continue;
    const target = join(context, source);
    await mkdir(dirname(target), { recursive: true });
    await copyFile(join(root, source), target);
    digest.update(source).update("\0").update(createHash("sha256").update(await readFile(target)).digest());
  }
  const build = digest.digest("hex");
  await writeFile(join(context, "carbon-build"), build);
  return { context, build };
}

if (import.meta.main) {
  try {
    const shared = parseEnv(await readFile(process.argv[2], "utf8"));
    const dir = fileURLToPath(new URL("../.wrangler/hosted/", import.meta.url));
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const configs = betaConfigurations(shared, await buildContext(dir));
    for (const [role, config] of Object.entries(configs)) {
      await writeFile(join(dir, `${role}.json`), JSON.stringify(config, null, 2) + "\n", { mode: 0o600 });
    }
    console.log("Prepared five private Wrangler configurations in .wrangler/hosted. No routes, credentials or approvals.");
  } catch {
    console.error("Cannot prepare Cloudflare. Check the public hosted.env against ops/hosted.env.example.");
    process.exitCode = 1;
  }
}
