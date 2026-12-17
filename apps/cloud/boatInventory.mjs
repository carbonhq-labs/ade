import { createHmac } from "node:crypto";
import { now, requireThat } from "./plans.mjs";

const machineId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

function page({ sandboxes, pageInfo }) {
  requireThat(Array.isArray(sandboxes) && pageInfo?.hasMore === false && pageInfo.nextCursor === null &&
    Number.isSafeInteger(pageInfo.limit) && pageInfo.limit > 0 && sandboxes.length <= pageInfo.limit,
  "Incomplete Boat inventory.", 503);
  const seen = new Set();
  for (const { id, labels, state } of sandboxes) {
    requireThat(typeof id === "string" && /^bx_\w+$/.test(id) && !seen.has(id) &&
      typeof state === "string" && state && (labels === undefined ||
        (labels && typeof labels === "object" && !Array.isArray(labels) &&
          (labels.carbon_cloud === undefined || (typeof labels.carbon_cloud === "string" && machineId.test(labels.carbon_cloud))))),
    "Invalid Boat inventory.", 503);
    seen.add(id);
  }
  return sandboxes;
}

export function inventory(deployment, data, capturedAt) {
  requireThat(typeof deployment === "string" && /^[a-z0-9][a-z0-9-]{2,44}$/.test(deployment), "Missing deployment.");
  const items = page(data).map(({ id, labels, state }) => ({
    id, machine: labels?.carbon_cloud ?? null,
    state: ["ready", "idle", "running"].includes(state) ? "running" :
      ["archived", "stopped"].includes(state) ? "stopped" : "unknown",
  }));
  return { deployment, complete: true, capturedAt, items };
}

export function hostedAllocation(boat, { deployment, workerSecret }) {
  const proof = id => createHmac("sha256", workerSecret).update(JSON.stringify(["carbon/boat-allocation/v1", deployment, id])).digest("hex");
  const fleet = async () => page(JSON.parse(await boat("list", "--all", "--json")));
  async function find(id, provider) {
    requireThat(machineId.test(id) && (provider == null || /^bx_\w+$/.test(provider)), "Invalid machine identity.", 409);
    const rows = provider ? (await fleet()).filter(vm => vm.id === provider || vm.labels?.carbon_cloud === id) :
      page(JSON.parse(await boat("list", "--label", `carbon_cloud=${id}`, "--json")));
    if (!rows.length) return;
    const [row] = rows;
    requireThat(rows.length === 1 && row.access === "owner" && row.labels?.carbon_cloud === id &&
      row.labels.carbon_allocation === proof(id) && (!provider || row.id === provider), "Cannot verify the interrupted allocation.", 409);
    return row;
  }
  async function discard(id, provider) {
    await boat("delete", provider, "--yes");
    requireThat(!(await fleet()).some(vm => vm.id === provider || vm.labels?.carbon_cloud === id), "Boat cleanup still pending.", 503);
  }
  return {
    label: id => "carbon_allocation=" + proof(id),
    async verifyFleet(op, provider) {
      const rows = await fleet();
      const machines = new Set();
      for (const row of rows) {
        const id = row.labels?.carbon_cloud;
        requireThat(row.access === "owner" && machineId.test(id) && !machines.has(id) && row.labels.carbon_allocation === proof(id),
          "Unrecognized Boat inventory.", 503);
        machines.add(id);
        const active = op === "extend" && row.id === provider;
        requireThat(active ? ["running", "ready", "idle"].includes(row.state) : ["archived", "stopped"].includes(row.state),
          "Unexpected active Boat machine.", 503);
      }
      requireThat(op === "new" || rows.some(row => row.id === provider), "Missing supervised machine.", 503);
    },
    async verifyStop(id, provider, stopped) {
      requireThat(provider != null, "Missing machine identity.", 409);
      const row = await find(id, provider);
      requireThat(row && (!stopped || ["archived", "stopped"].includes(row.state)), "Cannot confirm Boat stop.", 503);
    },
    async remove(id, provider, remember) {
      const row = await find(id, provider);
      if (!row) return;
      if (!provider) await remember(row.id);
      await discard(id, row.id);
    },
    async removeStopped(id, provider, reconcile) {
      requireThat(provider != null, "Missing machine identity.", 409);
      const row = await find(id, provider);
      if (reconcile) return requireThat(!row, "The disk is still present.", 409);
      requireThat(row && ["archived", "stopped"].includes(row.state), "Cannot confirm Boat stop.", 503);
      await discard(id, row.id);
    },
  };
}

if (import.meta.main) {
  try {
    const capturedAt = now();
    let input = "";
    for await (const chunk of process.stdin.setEncoding("utf8")) {
      input += chunk;
      requireThat(input.length <= 4 * 1024 * 1024, "Inventory too large.");
    }
    console.log(JSON.stringify(inventory(process.env.CARBON_SPLIT_NAME, JSON.parse(input), capturedAt)));
  } catch {
    console.error("Unable to verify a complete Boat inventory.");
    process.exitCode = 1;
  }
}
