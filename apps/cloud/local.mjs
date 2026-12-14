import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, copyFile, chmod, readFile, rm, symlink } from "node:fs/promises";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { initialize, chat } from "./carbon.mjs";

export async function local() {
  const root = await mkdtemp("/tmp/carbon-cloud-");
  const live = new Map();
  const binary = fileURLToPath(new URL("../desktop/src-tauri/target/debug/carbon-serve", import.meta.url));
  await copyFile(new URL("fixture-agent.mjs", import.meta.url), root + "/claude");
  await chmod(root + "/claude", 0o700);
  await symlink(process.execPath, root + "/node");
  async function stop(m, remove) {
    const proc = live.get(m.id)?.proc;
    if (proc?.exitCode === null && !proc.signalCode && proc.kill()) await once(proc, "exit");
    live.delete(m.id);
    if (remove) await rm(root + "/" + m.id, { recursive: true, force: true });
  }
  return {
    simulated: true, requiresModel: true,
    async start(m, repo, deadline, key, save) {
      const home = root + "/" + m.id;
      const path = home + "/project";
      await mkdir(path, { recursive: true });
      const state = home + "/.carbon";
      await rm(state + "/serve-port", { force: true });
      const proc = spawn(binary, ["--port", "0"], {
        cwd: home, stdio: "ignore",
        env: { HOME: home, CARBON_HOME: state, CARBON_NO_ANALYTICS: "1", PATH: root + ":/usr/bin:/bin" },
      });
      await once(proc, "spawn");
      live.set(m.id, { proc });
      save(m.id);
      for (let i = 0; i < 150; i++) {
        const marker = await readFile(state + "/serve-port", "utf8").catch(() => "");
        if (marker && proc.exitCode === null) {
          const conn = { proc, home, port: Number(marker.split("\n")[0]), token: (await readFile(state + "/serve-token", "utf8")).trim() };
          live.set(m.id, conn);
          return initialize(conn, m, repo ? path : null);
        }
        await wait(50);
      }
      throw new Error("Local carbon-serve failed to start.");
    },
    chat: (m, prompt, task) => chat(live.get(m.id), m, prompt, task),
    stop,
    async close() {
      for (const id of live.keys()) await stop({ id }, true);
      await rm(root, { recursive: true, force: true });
    },
  };
}
