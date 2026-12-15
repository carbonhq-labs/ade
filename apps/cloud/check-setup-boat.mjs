import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { availableFleet, boatDriver } from "./boat.mjs";
import { now } from "./plans.mjs";

if (!process.argv.includes("--bill-boat")) throw new Error("Pass --bill-boat to pay for two small machines and one temporary saved snapshot.");
const fleet = await availableFleet();
if (!fleet.savedSnapshots || !fleet.sizes.some(s => s.id === "small" && s.available)) {
  throw new Error("This Boat account needs small machines and saved snapshots. No machine started.");
}
const driver = boatDriver();
const project = randomUUID();
const snapshot = "carbon-" + project.replaceAll("-", "");
const repository = {
  repo: "", branch: "", lazy: false, timeouts: { initialize: 60, refresh: 60 },
  scripts: { initialize: `printf %s '${project}' > proof`, refresh: "exit 1" },
  startup: [
    { name: "Check disk", command: `test "$(cat proof)" = '${project}' && test ! -e "$HOME/.carbon/serve-token"`, timeout: 30 },
    { name: "Check readiness", command: "python3 -m http.server 8123 --bind 127.0.0.1", port: 8123, timeout: 30 },
  ],
};
let baked = false;
const ids = [];
console.log("Disposable snapshot:", snapshot);
try {
  for (const build of ["bake", "verify"]) {
    const m = { id: randomUUID(), kind: "setup", project, size: "small", creator: "smoke", harness: "claude_code",
      config: { build, version: 1, snapshot, restore: build === "verify", heads: {}, repositories: [repository],
        log: line => console.log(build, line) } };
    console.log("Cleanup label: carbon_cloud=" + m.id);
    try {
      const result = await driver.start(m, "", now() + 600, null, id => {
        m.provider = id;
        ids.push(id);
        console.log("Created", id);
      });
      assert.equal(result, "build");
      if (build === "bake") baked = true;
    } finally {
      await driver.stop(m, true);
      console.log("Deleted", m.provider ?? m.id);
    }
  }
  assert.equal(new Set(ids).size, 2);
  console.log("Verified the saved disk and service readiness on a separate machine.");
} finally {
  driver.close();
  if (baked) {
    await driver.removeSnapshot(snapshot);
    console.log("Removed saved snapshot.");
  } else await driver.removeSnapshot(snapshot).catch(() => console.warn("Check for an incomplete snapshot:", snapshot));
  for (const id of ids) {
    try {
      const { stdout } = await promisify(execFile)("boat", ["--no-update", "usage", id, "--json"], { timeout: 15000 });
      const usage = JSON.parse(stdout);
      console.log(id, "dollars", Number(usage.dollars), "running", usage.running === true);
    } catch { console.warn("Check usage for", id); }
  }
}
