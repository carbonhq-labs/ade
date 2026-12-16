import { randomUUID } from "node:crypto";
import { field, requireThat, Refusal } from "./plans.mjs";
import { crewOutcomes } from "./crewProtocol.mjs";

export function rpc({ port, token }, cmd, args = {}, timeout = 30_000) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}`);
    const timer = setTimeout(fail, timeout);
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
        else if (reply.id === 1 && (Object.hasOwn(reply, "ok") ||
          (cmd === "get_session_recovery" && reply.err === "unknown command get_session_recovery"))) {
          socket.onclose = null;
          resolve(reply.ok);
          done();
        } else if (reply.err && ["managed_capture", "managed_restore", "managed_install"].includes(cmd)) {
          const error = new Refusal(409, "Checkpoint refused. Use the same commit and LF checkouts without Git filters. Check for local edits, sensitive files or an outdated Carbon server.");
          if (cmd === "managed_install") error.restoreRefused = true;
          reject(error);
          done();
        } else if (reply.err) fail();
      } catch { fail(); }
    };
  });
}
async function send(conn, id, cwd, prompt, fresh, harness, model, options = {}, delivery) {
  return rpc(conn, "send_msg", {
    sessionId: id, cwd, prompt, harness, model, delivery, attachmentPaths: [],
    permissionMode: options.permissionMode ?? "auto", effort: options.effort, fast: options.fast ?? false, useWorktree: false, isNewSession: fresh,
  });
}
export async function initialize(conn, machine, path) {
  if (!machine.session && path) await rpc(conn, "add_project", { path });
  const harness = machine.harness ?? "claude_code";
  const previous = machine.config?.previousServers ?? [];
  for (const { name } of previous) {
    if (!machine.config.servers.some(s => s.name === name)) await rpc(conn, "remove_mcp_server", { target: { file: "carbon" }, name });
  }
  for (const server of machine.config?.servers ?? []) {
    const old = previous.find(s => s.name === server.name);
    if (server.url !== old?.url) await rpc(conn, "save_mcp_server", { target: { file: "carbon" }, original: old?.name ?? null, server: { ...server, transport: "http" } });
  }
  if (machine.session) return machine.session;
  if (machine.kind === "atom") {
    await machine.beforeInitialSend?.();
    const id = await rpc(conn, "atom_create", { name: machine.name, harness });
    const { atoms } = await rpc(conn, "atom_list");
    return atoms.find(a => a.id === id).sessionId;
  }
  const id = randomUUID();
  const defaults = { claude_code: "opus", codex: "gpt-6.1-sol", grok: "grok-4.7" };
  await machine.beforeInitialSend?.(id);
  await send(conn, id, path ?? conn.home, machine.prompt ?? machine.name, true, harness, machine.model ?? defaults[harness] ?? "", machine);
  return id;
}
async function scope(conn, machine, task) {
  requireThat(conn && machine.session, "Session unavailable.", 409);
  const index = await rpc(conn, "list_session_index_items", { archived: false });
  const sessions = index.filter(s => s.sessionId === machine.session || s.parentSessionId === machine.session);
  requireThat(sessions.some(s => s.sessionId === machine.session), "Session unavailable.", 409);
  const target = sessions.find(s => s.sessionId === (task ?? machine.session));
  requireThat(target, "Unknown task.", 403);
  return { sessions, target };
}

async function liveState(conn, sessions) {
  const live = await rpc(conn, "live_state");
  const ids = new Set(sessions.map(s => s.sessionId));
  const asks = live.asks.filter(({ sessionId, payload }) => ids.has(sessionId) &&
    (payload.type === "permission_requested" || payload.type === "questions_asked")).map(a => a.payload);
  const queued = live.queued.filter(q => ids.has(q.sessionId)).flatMap(q => q.queued
    .filter(m => m.sessionId === q.sessionId).map(({ id, text }) => ({ id, text })));
  return { asks, queued };
}

export async function pulse(conn, machine) {
  const { sessions } = await scope(conn, machine);
  const { asks, queued } = await liveState(conn, sessions);
  return { working: queued.length > 0 || sessions.some(s => s.status === "in_progress"), waiting: asks.length > 0, queued };
}

export async function chat(conn, machine, prompt, task, delivery, crewTurn) {
  requireThat(delivery === undefined || delivery === "steer" || delivery === "queue", "Check message delivery.");
  const { target, sessions } = await scope(conn, machine, task);
  let sent;
  if (prompt) {
    requireThat(target.harness === (machine.harness ?? "claude_code"), "This task uses another model connection.", 409);
    await machine.beforeReply?.();
    sent = await send(conn, target.sessionId, target.cwd, prompt, false, target.harness, target.model, target, delivery);
  }
  const result = await transcript(conn, machine, target, sessions, crewTurn);
  if (sent?.queued) result.queuedId = sent.queued.id;
  return result;
}

function checkAnswers(questions, answers) {
  requireThat(answers && typeof answers === "object" && !Array.isArray(answers), "Check the answers.");
  for (const [key, value] of Object.entries(answers)) {
    const question = questions.find(q => q.question === key);
    requireThat(question, "Unknown question.");
    field(value, "answer", 16000);
    if (!question.freeText) {
      const offered = label => question.options.some(o => o.label === label);
      requireThat(offered(value) || (question.multiSelect && value.split(/,\s*/).every(offered)), "Choose an offered answer.");
    }
  }
}

export async function control(conn, machine, task, data) {
  const { target, sessions } = await scope(conn, machine, task);
  const { sessionId } = target;
  const { op, messageId, requestId, optionId, answers } = data ?? {};
  if (op === "interrupt") {
    requireThat(target.status === "in_progress", "The turn has ended.", 409);
    await rpc(conn, "interrupt_session", { sessionId });
  } else if (op === "cancelQueued" || op === "steerQueued") {
    field(messageId, "message ID");
    const { queued } = await liveState(conn, [target]);
    if (op === "cancelQueued") {
      requireThat(queued.at(-1)?.id === messageId, "Only the newest queued message can be cancelled.", 409);
      const removed = await rpc(conn, "cancel_queued", { sessionId });
      requireThat(removed?.id === messageId, "The queue has changed.", 409);
    } else {
      requireThat(queued.some(m => m.id === messageId), "Message no longer queued.", 409);
      requireThat(await rpc(conn, "steer_queued", { sessionId, messageId }), "The turn has ended.", 409);
    }
  } else if (op === "permission" || op === "answer") {
    field(requestId, "request ID", 512);
    const { asks } = await liveState(conn, [target]);
    const type = op === "permission" ? "permission_requested" : "questions_asked";
    const ask = asks.find(a => a.type === type && a.requestId === requestId);
    requireThat(ask, "Request no longer pending.", 409);
    if (op === "permission") {
      field(optionId, "option ID", 512);
      requireThat(ask.options.some(o => o.id === optionId), "Unknown permission option.");
      await rpc(conn, "respond_permission", { sessionId, requestId, optionId });
    } else {
      checkAnswers(ask.questions, answers);
      await rpc(conn, "answer_questions", { sessionId, requestId, answers });
    }
  } else throw new Refusal(400, "Unknown control.");
  return transcript(conn, machine, target, sessions);
}

const validCursor = value => Number.isSafeInteger(value) && value > 0;

function turnKind({ status, stopReason, authFailed }) {
  if (authFailed) return "failed";
  if (/interrupt|cancel|abort/i.test(stopReason)) return "interrupted";
  if (status === "error" || /max_tokens|max_turns|length|error|refusal|context_window_exceeded/i.test(stopReason)) return "failed";
  if (status === "success") return "completed";
}

function signal({ ts, seq }, id, kind) {
  const created = typeof ts === "string" && ts.includes("T") ? Math.floor(Date.parse(ts) / 1000) : NaN;
  return Number.isFinite(created) ? { seq, id, kind, created } : { seq, id, kind };
}

const maxSignalPages = 4;
const signalId = id => typeof id === "string" && id.length > 0 && id.length <= 512 && !id.includes("\0");

async function taskTurns(read, sessionId, after) {
  let page = after ? await read("get_session_recovery", { sessionId, after: [after] }) : undefined;
  if (page === undefined) {
    page = await read("get_session_by_id", { sessionId, turns: 30 });
    requireThat(page?.sessionId === sessionId, "Session unavailable.", 409);
  }
  const recovered = page?.reset === false;
  let cursor, before;
  const turns = new Map();
  for (let n = 1; ; n++) {
    requireThat(Array.isArray(page?.events) && (page.sessionId === undefined || page.sessionId === sessionId),
      "Session unavailable.", 409);
    for (let i = page.events.length - 1; i >= 0; i--) {
      const e = page.events[i];
      if (e.sessionId !== sessionId || e.subagent || !signalId(e.id)) continue;
      cursor ??= e.id;
      if (e.id === after) return { cursor, turns };
      if (e.payload.type !== "turn_completed") continue;
      const kind = turnKind(e.payload);
      if (kind) turns.set(e.id, signal(e, e.id, kind));
    }
    if (recovered) break;
    if (page.olderBefore == null) return { cursor: cursor ?? null, turns: after ? new Map() : turns };
    requireThat(validCursor(page.olderBefore) && (before === undefined || page.olderBefore < before),
      "Invalid conversation cursor from Carbon.", 502);
    if (n === maxSignalPages) break;
    before = page.olderBefore;
    page = await read("get_session_page", { sessionId, turns: 30, before });
  }
  return { cursor: cursor ?? after, turns };
}

export async function taskSignals(conn, machine, after = null) {
  const sessionId = machine.session;
  requireThat(conn && sessionId, "Session unavailable.", 409);
  const deadline = performance.now() + 5000;
  const read = (cmd, args) => rpc(conn, cmd, args, Math.max(1, deadline - performance.now()));
  const { cursor, turns } = await taskTurns(read, sessionId, after);
  const live = await read("live_state");
  const asks = new Map();
  for (const e of live.asks) {
    if (e.sessionId !== sessionId || e.subagent) continue;
    const { type, requestId } = e.payload;
    if (!signalId(requestId)) continue;
    if (type === "permission_requested" || type === "questions_asked") {
      asks.set(requestId, signal(e, requestId, type === "permission_requested" ? "permission" : "question"));
    }
  }
  const events = [...turns.values()].reverse().concat([...asks.values()]);
  if (events.every(e => Number.isSafeInteger(e.seq))) events.sort((a, b) => a.seq - b.seq);
  return { cursor, events: events.map(({ seq, ...event }) => event) };
}

async function messagePage(conn, machine, sessionId, before) {
  const snapshot = await rpc(conn, before === undefined ? "get_session_by_id" : "get_session_page",
    { sessionId, turns: 30, before });
  requireThat(Array.isArray(snapshot?.events) && (snapshot.sessionId === sessionId ||
    (before !== undefined && snapshot.sessionId === undefined)), "Session unavailable.", 409);
  const events = snapshot.events.filter(e => e.sessionId === sessionId);
  const messages = events.flatMap(({ payload }) => {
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
  return { events, messages, status: snapshot.status, olderBefore: snapshot.olderBefore ?? null };
}

export async function history(conn, machine, before) {
  requireThat(conn && machine.session, "Session unavailable.", 409);
  requireThat(before === undefined || validCursor(before), "Check the conversation cursor.");
  const { messages, olderBefore } = await messagePage(conn, machine, machine.session, before);
  requireThat(olderBefore === null || (validCursor(olderBefore) && (before === undefined || olderBefore < before)),
    "Invalid conversation cursor from Carbon.", 502);
  return { messages, olderBefore };
}

async function transcript(conn, machine, target, sessions, crewTurn) {
  const tasks = sessions.filter(s => s.parentSessionId === machine.session)
    .map(({ sessionId, title }) => ({ id: sessionId, title }));
  const [{ events, messages, status, olderBefore }, { asks, queued }] = await Promise.all([
    messagePage(conn, machine, target.sessionId),
    liveState(conn, [target]),
  ]);
  const outcomes = {};
  let run;
  for (const { payload, subagent } of events) {
    if (subagent) continue;
    if (payload.type === "user_message") run = payload.text.match(/\[Automation run ([a-f0-9-]{36})\]$/)?.[1];
    if (run && payload.type === "turn_completed") {
      outcomes[run] = turnKind(payload) === "completed" ? "success" : "error";
      run = undefined;
    }
  }
  const last = events.findLast(e => e.payload.type === "turn_completed")?.payload;
  const working = status === "in_progress" || queued.length > 0;
  const tail = {};
  const crew = crewOutcomes(events, tail);
  let cursor = olderBefore;
  while (crewTurn && !working && !asks.length && !crew[crewTurn] && cursor !== null) {
    requireThat(validCursor(cursor), "Invalid conversation cursor from Carbon.", 502);
    const page = await messagePage(conn, machine, target.sessionId, cursor);
    requireThat(page.olderBefore === null || page.olderBefore < cursor, "Invalid conversation cursor from Carbon.", 502);
    const outcome = crewOutcomes(page.events, tail)[crewTurn];
    if (outcome) crew[crewTurn] = outcome;
    cursor = page.olderBefore;
  }
  return { session: target.sessionId, tasks, messages, outcomes, crew, lastTurn: last?.authFailed ? "error" : last?.status,
    working, queued, asks };
}
