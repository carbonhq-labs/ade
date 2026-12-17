import assert from "node:assert/strict";
import { currentLimits } from "./fixture-hosted.mjs";
import { privateBoatWorker } from "./splitWorker.mjs";

assert(process.send && !process.env.BOAT_API_KEY && process.env.CARBON_TEST_PG_SOCKET?.startsWith("/"));
process.once("message", async config => {
  assert.equal(new URL(config.databaseUrl).searchParams.get("host"), process.env.CARBON_TEST_PG_SOCKET);
  assert.match(config.deployment, /^host[a-f0-9]{32}$/);
  const worker = await privateBoatWorker(config, {
    async boat(op, ...args) {
      if (op === "limits") return JSON.stringify({ currentLimits, machineTypes: [{ type: "small", available: true }] });
      assert.equal(op, "new");
      process.send(args.filter((_, i) => args[i - 1] === "--label"));
      return new Promise(() => {});
    },
    github: async () => Response.json({ id: 1, full_name: "studio/demo", permissions: { pull: true } }),
    forward: assert.fail, openTunnel: assert.fail,
  });
  await worker.drain();
  process.exitCode = 1;
  await worker.close();
  process.disconnect();
});
