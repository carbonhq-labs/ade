import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { hostedAllocation, inventory } from "./boatInventory.mjs";
import { secret } from "./store.mjs";

const page = sandboxes => ({ pageInfo: { hasMore: false, nextCursor: null, limit: 200 }, sandboxes });

test("the inventory adapter drops provider details, not stopped disks or unknown machines", () => {
  const id = randomUUID();
  const row = { id: "bx_one", labels: { carbon_cloud: id, extra: secret() }, state: "idle", name: "private" };
  const input = page([row, { id: "bx_two", state: "archived" }, { id: "bx_three", state: "error" }]);
  assert.deepEqual(inventory("hosted-test", input, 100), {
    deployment: "hosted-test", complete: true, capturedAt: 100,
    items: [{ id: row.id, machine: id, state: "running" }, { id: "bx_two", machine: null, state: "stopped" },
      { id: "bx_three", machine: null, state: "unknown" }],
  });
  for (const invalid of [{}, { ...input, pageInfo: { ...input.pageInfo, hasMore: true } },
    { ...input, pageInfo: { ...input.pageInfo, nextCursor: "more" } }, page([row, row]),
    page([{ ...row, labels: { carbon_cloud: "unknown" } }]), page([{ ...row, id: "--all" }])]) {
    assert.throws(() => inventory("hosted-test", invalid, 100));
  }
});

test("interrupted Boat allocation cleanup refuses ambiguous, foreign or incomplete inventory and confirms disappearance", async () => {
  const id = randomUUID(), config = { workerSecret: secret(), deployment: "test" };
  const calls = [];
  let response;
  const allocation = hostedAllocation(async (...args) => {
    calls.push(args);
    if (args[0] === "list") return JSON.stringify(response);
  }, config);
  const row = { id: "bx_one", state: "running", access: "owner",
    labels: { carbon_cloud: id, carbon_allocation: allocation.label(id).split("=")[1] } };
  for (const invalid of [page([row, { ...row, id: "bx_other" }]), page([{ ...row, access: "view" }]),
    page([{ ...row, labels: { carbon_cloud: id } }]), page([{ ...row, labels: { ...row.labels, carbon_cloud: randomUUID() } }]),
    { ...page([row]), pageInfo: { hasMore: true } }]) {
    response = invalid;
    await assert.rejects(allocation.removeUnrecorded(id));
  }
  assert(calls.every(args => args.join(" ") === `list --label carbon_cloud=${id} --json`));
  response = page([row]);
  await assert.rejects(allocation.removeUnrecorded(id), /pending/);
  assert.deepEqual(calls.at(-2), ["delete", row.id, "--yes"]);
  response = page([]);
  await allocation.removeUnrecorded(id);
  assert.equal(calls.filter(([op]) => op === "delete").length, 1);
});

test("removing the label without removing the disk is not a successful cleanup", async () => {
  const id = randomUUID();
  const allocation = hostedAllocation(async (op, flag) => {
    if (op === "delete") return;
    const row = { id: "bx_lost", state: "stopped", access: "owner" };
    if (flag === "--label") row.labels = { carbon_cloud: id, carbon_allocation: allocation.label(id).split("=")[1] };
    return JSON.stringify(page([row]));
  }, { workerSecret: secret(), deployment: "test" });
  await assert.rejects(allocation.removeUnrecorded(id), /pending/);
});
