#!/usr/bin/env node
// Points carbonhq.sh at Vercel or at the Cloudflare copy of the site. Run from
// the repo root:
//
//   pnpm domain status
//   pnpm domain cloudflare   # serve carbonhq.sh from the carbon-web worker
//   pnpm domain vercel       # serve it from Vercel again
//
// Needs CLOUDFLARE_API_TOKEN with Zone DNS Edit and Zone Workers Routes Edit
// on carbonhq.sh, and Account Workers Scripts Edit. See apps/web/CLOUDFLARE.md.
//
// Only the apex moves. www stays on Vercel, which keeps serving its last
// deploy whatever the deploy cap says and redirects to the apex.

const ZONE = "carbonhq.sh";
const WORKER = "carbon-web";
// Vercel's own record for the apex, as its DNS held it. A CNAME at the apex is
// flattened by Cloudflare, and follows Vercel when its addresses change.
const VERCEL_TARGET = "1665f4641b5a1933.vercel-dns-017.com";
const ADDRESS_TYPES = new Set(["A", "AAAA", "CNAME"]);

const token = process.env.CLOUDFLARE_API_TOKEN;
if (!token) {
  console.error("CLOUDFLARE_API_TOKEN is not set. See apps/web/CLOUDFLARE.md.");
  process.exit(1);
}

async function api(method, path, body) {
  const response = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: body && JSON.stringify(body),
  });
  const json = await response.json();
  if (!json.success) {
    throw new Error(`${method} ${path}: ${json.errors.map((error) => error.message).join("; ")}`);
  }
  return json.result;
}

const [zone] = await api("GET", `/zones?name=${ZONE}`);
if (!zone) throw new Error(`No Cloudflare zone named ${ZONE} reachable with this token.`);
const account = zone.account.id;

async function state() {
  const records = (await api("GET", `/zones/${zone.id}/dns_records?name=${ZONE}&per_page=100`))
    .filter((record) => ADDRESS_TYPES.has(record.type));
  const domains = await api("GET", `/accounts/${account}/workers/domains?hostname=${ZONE}`);
  return { records, domain: domains.find((domain) => domain.hostname === ZONE) };
}

function describe({ records, domain }) {
  if (domain) return `Cloudflare (worker ${domain.service})`;
  if (records.length) return `Vercel (${records.map((record) => `${record.type} ${record.content}`).join(", ")})`;
  return "nothing: the apex has no address record";
}

/// Points the apex at Vercel: one DNS-only CNAME, replacing any other address record.
async function pointAtVercel(records) {
  if (records.some((record) => record.type === "CNAME" && record.content === VERCEL_TARGET)) return;
  for (const record of records) await api("DELETE", `/zones/${zone.id}/dns_records/${record.id}`);
  // DNS only: proxied through Cloudflare, Vercel could no longer issue the apex's certificate.
  await api("POST", `/zones/${zone.id}/dns_records`, {
    type: "CNAME",
    name: ZONE,
    content: VERCEL_TARGET,
    proxied: false,
    ttl: 60,
  });
}

// Nothing here waits on the site answering: a switch is a few API calls and
// must finish in seconds, since a run killed between a delete and the next
// create leaves the apex with no address at all (it happened, CBN-330). Check
// the site afterwards with `curl -sI https://carbonhq.sh/ | grep server`, once
// the old answer's 60s TTL has passed; a new custom domain may also wait a
// minute or two on its certificate.
const command = process.argv[2];
const current = await state();

if (command === "status" || !command) {
  console.log(`${ZONE} is served by ${describe(current)}.`);
} else if (command === "cloudflare") {
  if (current.domain) {
    console.log(`Already on Cloudflare: ${describe(current)}.`);
  } else {
    // A custom domain refuses a hostname that already has address records,
    // so the apex is offline from these deletes until the attach lands.
    for (const record of current.records) await api("DELETE", `/zones/${zone.id}/dns_records/${record.id}`);
    try {
      await api("PUT", `/accounts/${account}/workers/domains`, {
        hostname: ZONE,
        service: WORKER,
        zone_id: zone.id,
        environment: "production",
      });
    } catch (error) {
      await pointAtVercel([]);
      console.error(`Could not attach the worker, so ${ZONE} points at Vercel again.`);
      throw error;
    }
  }
  console.log(`${ZONE} is now served by ${describe(await state())}.`);
} else if (command === "vercel") {
  if (current.domain) await api("DELETE", `/accounts/${account}/workers/domains/${current.domain.id}`);
  await pointAtVercel((await state()).records);
  console.log(`${ZONE} is now served by ${describe(await state())}.`);
} else {
  console.error("Usage: pnpm domain status|cloudflare|vercel");
  process.exit(1);
}
