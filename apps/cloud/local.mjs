import { spawn } from "node:child_process";
import { once } from "node:events";
import { writeFile, mkdir, mkdtemp, copyFile, chmod, readFile, rm, symlink } from "node:fs/promises";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { initialize, chat, control, pulse, taskSignals } from "./carbon.mjs";

export async function local(agent = new URL("fixture-agent.mjs", import.meta.url), prepare) {
  const root = await mkdtemp("/tmp/carbon-cloud-");
  const live = new Map();
  const binary = fileURLToPath(new URL("../desktop/src-tauri/target/debug/carbon-serve", import.meta.url));
  await copyFile(agent, root + "/claude");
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
    async github(url, options) {
      const sample = { number: 1, title: "Test change", user: { login: "demo" }, labels: [], state: "open",
        head: { sha: "a1b2c3d" }, base: { ref: "main" } };
      if (options.method === "POST") return Response.json({ html_url: null });
      if (url.includes("/files?")) return Response.json([{ filename: "demo.js", patch: "+const greeting = 'Hello'" }]);
      if (url.includes("/pulls?")) return Response.json([sample]);
      if (url.endsWith("/pulls/1")) return Response.json(sample);
      return Response.json({ permissions: { push: true } });
    },
    async start(m, repo, deadline, key, save) {
      const home = root + "/" + m.id;
      const path = home + "/project";
      await mkdir(path, { recursive: true });
      if (!m.session) await prepare?.(m, path);
      for (const file of m.session ? [] : m.config?.files ?? []) {
        const target = path + "/" + file.path;
        await mkdir(target.slice(0, target.lastIndexOf("/")), { recursive: true });
        await writeFile(target, Buffer.from(file.content, "base64"), { flag: "wx" });
      }
      const state = home + "/.carbon";
      await rm(state + "/serve-port", { force: true });
      const proc = spawn(binary, ["--port", "0"], {
        cwd: home, stdio: ["pipe", "ignore", "ignore"],
        env: { HOME: home, CARBON_HOME: state, CARBON_NO_ANALYTICS: "1", CARBON_LOCAL_GUEST: "1", PATH: root + ":/usr/bin:/bin" },
      });
      await once(proc, "spawn");
      live.set(m.id, { proc });
      await save(m.id);
      for (let i = 0; i < 150; i++) {
        const marker = await readFile(state + "/serve-port", "utf8").catch(() => "");
        if (marker && proc.exitCode === null) {
          const conn = { proc, home, port: Number(marker.split("\n")[0]), token: (await readFile(state + "/serve-token", "utf8")).trim() };
          live.set(m.id, conn);
          return initialize(conn, m, m.project ? path : null);
        }
        await wait(50);
      }
      throw new Error("Local carbon-serve failed to start.");
    },
    chat: (m, prompt, task, delivery) => chat(live.get(m.id), m, prompt, task, delivery),
    control: (m, task, data) => control(live.get(m.id), m, task, data),
    pulse: m => pulse(live.get(m.id), m),
    taskSignals: (m, after) => taskSignals(live.get(m.id), m, after),
    stop,
    async close() {
      for (const id of live.keys()) await stop({ id }, true);
      await rm(root, { recursive: true, force: true });
    },
  };
}
