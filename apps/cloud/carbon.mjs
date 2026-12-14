import { randomUUID } from "node:crypto";
import { requireThat, Refusal } from "./plans.mjs";

export function rpc({ port, token }, cmd, args = {}) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}`);
    const timer = setTimeout(fail, 30_000);
    function done() {
      clearTimeout(timer);
      socket.close();
    }
    function fail() {
      reject(new Refusal(502, "Cloud couldn’t reach Carbon on this machine."));
      done();
    }
    socket.onopen = () => socket.send(JSON.stringify({ v: 1, token }));
    socket.onerror = socket.onclose = fail;
    socket.onmessage = ({ data }) => {
      try {
        const reply = JSON.parse(data);
        if (reply.v === 1) socket.send(JSON.stringify({ id: 1, cmd, args }));
        else if (reply.id === 1 && Object.hasOwn(reply, "ok")) {
          socket.onclose = null;
          resolve(reply.ok);
          done();
        } else if (reply.err) fail();
      } catch { fail(); }
    };
  });
}
async function send(conn, id, cwd, prompt, fresh, harness, model, options = {}) {
  await rpc(conn, "send_msg", {
    sessionId: id, cwd, prompt, harness, model, attachmentPaths: [],
    permissionMode: options.permissionMode ?? "auto", effort: options.effort, fast: options.fast ?? false, useWorktree: false, isNewSession: fresh,
  });
}
export async function initialize(conn, machine, path) {
  if (machine.session) return machine.session;
  if (path) await rpc(conn, "add_project", { path });
  const harness = machine.harness ?? "claude_code";
  if (machine.kind === "atom") {
    const id = await rpc(conn, "atom_create", { name: machine.name, harness });
    const { atoms } = await rpc(conn, "atom_list");
    return atoms.find(a => a.id === id).sessionId;
  }
  for (const server of machine.config?.servers ?? []) {
    await rpc(conn, "save_mcp_server", { target: { file: "carbon" }, original: null, server: { ...server, transport: "http" } });
  }
  const id = randomUUID();
  const defaults = { claude_code: "opus", codex: "gpt-6.1-sol", grok: "grok-4.7" };
  await send(conn, id, path ?? conn.home, machine.prompt ?? machine.name, true, harness, machine.model ?? defaults[harness] ?? "", machine);
  return id;
}
export async function chat(conn, machine, prompt, task) {
  const sessions = await rpc(conn, "list_session_index_items", { archived: false });
  const tasks = sessions.filter(s => s.parentSessionId === machine.session)
    .map(({ sessionId, title }) => ({ id: sessionId, title }));
  const id = task ?? machine.session;
  requireThat(id === machine.session || tasks.some(t => t.id === id), "Unknown task.", 403);
  const target = sessions.find(s => s.sessionId === id);
  requireThat(target, "Session unavailable.", 409);
  if (prompt) {
    requireThat(target.harness === (machine.harness ?? "claude_code"), "This task uses another model connection.", 409);
    await send(conn, id, target.cwd, prompt, false, target.harness, target.model, target);
  }
  const snapshot = await rpc(conn, "get_session_by_id", { sessionId: id, turns: 30 });
  const messages = snapshot.events.flatMap(({ payload }) => {
    if (machine.kind === "atom" && payload.type === "user_message" &&
        payload.text.startsWith("Read ATOM.md and AGENTS.md in your folder.")) return [];
    if (payload.type === "user_message") return [{ role: "user", text: payload.text }];
    if (payload.type === "tool_call_started" || payload.type === "tool_call_updated") {
      return [{ role: "tool", text: (payload.name ?? "Input") + " " + JSON.stringify(payload.input) }];
    }
    if (payload.type === "tool_call_completed") return [{ role: "output", text: payload.result?.text ?? "" }];
    if (payload.type === "assistant_text") return [{ role: "assistant", text: payload.text }];
    if (payload.type === "turn_completed" && payload.authFailed) return [{ role: "system", text: "Check the model connection." }];
    if (payload.type === "turn_completed" && payload.status === "error") {
      return [{ role: "system", text: "The turn failed. Check the model connection and try again." }];
    }
    return [];
  });
  const outcomes = {};
  let run;
  for (const { payload } of snapshot.events) {
    if (payload.type === "user_message") run = payload.text.match(/\[Automation run ([a-f0-9-]{36})\]$/)?.[1];
    if (run && payload.type === "turn_completed") {
      outcomes[run] = payload.authFailed ? "error" : payload.status;
      run = undefined;
    }
  }
  const last = snapshot.events.findLast(e => e.payload.type === "turn_completed")?.payload;
  return { tasks, messages, outcomes, lastTurn: last?.authFailed ? "error" : last?.status, working: target.status === "in_progress" };
}
