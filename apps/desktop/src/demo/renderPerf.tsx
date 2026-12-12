// What a render costs, measured on the whole app. Tauri's IPC is mocked in the
// page and answers from real session logs, which a live run replays as
// `agent_event`s with text deltas between them, so every layer above the
// transport is the shipping code. React's Profiler wraps App and counts commits
// and render time; a rAF loop counts frames over 50ms.
//
//   node scripts/render-perf-fixtures.mjs [home] [count]   # real logs, never committed
//   open /demo/render-perf.html
//
// The buttons run each case; `window.perf` runs the same from `carbon browser eval`.
// Read the numbers off a development build relative to each other: React's dev
// build is several times slower than production, and Profiler only runs in dev.
// For what the release pays, build it with `vite.perf.config.ts` and compare
// `shownMs` (click to newest reply on screen) and long frames; there
// `perf.profile(fn)` samples a JS profile. A pane off screen throttles frames,
// so keep `carbon browser record start` running through a measured run.

import { appRenders, byComponent, countsOf, slowTimers, tooltipOwners, topComponents, topTimers, topTooltipOwners } from "./renderPerfHook";
import { emit } from "@tauri-apps/api/event";
import { mockConvertFileSrc, mockIPC } from "@tauri-apps/api/mocks";
import React, { Profiler } from "react";
import ReactDOM from "react-dom/client";
import "streamdown/styles.css";

import type { AgentEvent, SessionIndexItem } from "@/types/events";

// `?fixtures=` moves them, for the production build, whose server skips dot-directories.
const CACHE = new URLSearchParams(location.search).get("fixtures") ?? "/node_modules/.cache/render-perf";
const index: SessionIndexItem[] = await fetch(`${CACHE}/index.json`).then((r) => r.json());
const logs = new Map<string, AgentEvent[]>();
await Promise.all(
  index.map(async (item) => {
    const text = await fetch(`${CACHE}/${item.sessionId}.jsonl`).then((r) => r.text());
    logs.set(item.sessionId, text.split("\n").filter(Boolean).map((line) => JSON.parse(line)));
  }),
);

/// Where the `turns`-th prompt before `end` starts, the way the server cuts a page.
function pageStart(events: AgentEvent[], end: number, turns: number): number {
  let seen = 0;
  for (let i = end - 1; i >= 0; i--) {
    if (events[i].payload.type === "user_message" && ++seen === turns) return i;
  }
  return 0;
}

const unknown = new Map<string, number>();
/// Older pages read, for `longChat`.
let pagesRead = 0;

function answer(cmd: string, a: Record<string, unknown>): unknown {
  switch (cmd) {
    case "list_session_index_items":
      return a.archived ? [] : index;
    case "get_session_by_id": {
      const item = index.find((i) => i.sessionId === a.sessionId);
      const events = logs.get(String(a.sessionId));
      if (!item || !events) return null;
      const start = typeof a.turns === "number" ? pageStart(events, events.length, a.turns) : 0;
      return { ...item, events: events.slice(start), olderBefore: start > 0 ? start : null };
    }
    case "get_session_page": {
      pagesRead++;
      const events = logs.get(String(a.sessionId)) ?? [];
      const end = Number(a.before);
      const start = pageStart(events, end, Number(a.turns));
      return { events: events.slice(start, end), olderBefore: start > 0 ? start : null };
    }
    case "get_session_recovery":
    case "local_server":
      return null;
    case "list_projects":
      return [...new Set(index.map((i) => i.projectPath))].map((path, n) => ({
        path, name: path.split("/").pop(), folders: [], icon: null, color: null, pinned: false, space: null,
        lastSelected: new Date(Date.now() - n * 1000).toISOString(),
      }));
    case "list_acp_agents":
      return { agents: [], error: null };
    case "get_feature_flags":
      return { pagesEnabled: true, canvasEnabled: true };
    case "get_integrations":
      return { linear: null, github: null };
    case "chromium_status":
      return { state: "absent" };
    case "agent_availability":
      return ["claude_code", "codex"].map((harness) => ({
        harness, available: true, label: harness, reason: "", installCommand: null, docsUrl: null, loginCommand: "", loginHint: null,
      }));
    case "work_status":
      return { dirty: 0, branch: "main", upstream: null, ahead: 0, defaultBranch: "main", aheadOfBase: 0 };
    case "changes_since":
      return { base: "a", head: "b", files: [], added: 0, removed: 0 };
    case "head_tree":
      return "tree";
    case "list_branches":
    case "fetch_branches":
      return { current: "main", branches: ["main"], defaultBase: "origin/main", dirty: 0 };
    default:
      unknown.set(cmd, (unknown.get(cmd) ?? 0) + 1);
      return /^(list_|log_|browser_tabs|subscription_usage|pr_marks|prs_for_branch)/.test(cmd) ? [] : null;
  }
}

mockConvertFileSrc("macos");
mockIPC(
  async (cmd, args) => {
    const a = (args ?? {}) as Record<string, unknown>;
    if (cmd === "server_invoke") return answer(String(a.cmd), (a.args ?? {}) as Record<string, unknown>);
    return answer(cmd, a);
  },
  { shouldMockEvents: true },
);

// ── measuring ─────────────────────────────────────────────────────────────────

const t0 = performance.now();
const stats = { commits: 0, renderMs: 0, maxCommitMs: 0, lastCommit: 0 };
const onRender: React.ProfilerOnRenderCallback = (_id, _phase, actual) => {
  stats.commits++;
  stats.renderMs += actual;
  stats.maxCommitMs = Math.max(stats.maxCommitMs, actual);
  stats.lastCommit = performance.now();
};

const frames = { count: 0, slow: 0, worstMs: 0 };
let lastFrame = performance.now();
const tick = (now: number) => {
  const gap = now - lastFrame;
  lastFrame = now;
  frames.count++;
  if (gap > 50) frames.slow++;
  frames.worstMs = Math.max(frames.worstMs, gap);
  requestAnimationFrame(tick);
};
requestAnimationFrame(tick);

let longTaskMs = 0;
try {
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) longTaskMs += entry.duration;
  }).observe({ type: "longtask", buffered: true });
} catch {
  // WebKit has no longtask entries; the frame counts still hold.
}

// Chromium's long-animation-frame entries split a slow frame into scripts (named
// by function and file) and style/layout, which is what Profiler cannot see.
type Loaf = { duration: number; layout: number; scripts: { fn: string; ms: number }[] };
let loafs: Loaf[] = [];
try {
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries() as unknown as Array<{
      duration: number; styleAndLayoutStart: number; startTime: number; renderStart: number;
      scripts: Array<{ duration: number; sourceFunctionName: string; sourceURL: string; invoker: string }>;
    }>) {
      loafs.push({
        duration: Math.round(entry.duration),
        layout: Math.round(entry.styleAndLayoutStart ? entry.startTime + entry.duration - entry.styleAndLayoutStart : 0),
        scripts: entry.scripts.map((s) => ({
          fn: `${s.sourceFunctionName || s.invoker} ${s.sourceURL.split("/").pop()?.split("?")[0] ?? ""}`,
          ms: Math.round(s.duration),
        })),
      });
    }
  }).observe({ type: "long-animation-frame", buffered: false });
} catch {
  // WebKit has none.
}

/// Long frames' time by script and by style/layout, worst first.
function attribution() {
  const byScript = new Map<string, number>();
  let layout = 0;
  for (const f of loafs) {
    layout += f.layout;
    for (const s of f.scripts) byScript.set(s.fn, (byScript.get(s.fn) ?? 0) + s.ms);
  }
  return {
    longFrames: loafs.length,
    longFrameMs: loafs.reduce((n, f) => n + f.duration, 0),
    styleLayoutMs: layout,
    topScripts: [...byScript].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([fn, ms]) => `${ms}ms ${fn}`),
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const round = (n: number) => Math.round(n * 10) / 10;

/// Resets the counters, runs `body`, then waits for commits to stop for `quietMs`.
async function measure(name: string, body: () => Promise<void> | void, quietMs = 500) {
  Object.assign(stats, { commits: 0, renderMs: 0, maxCommitMs: 0, lastCommit: performance.now() });
  Object.assign(frames, { count: 0, slow: 0, worstMs: 0 });
  longTaskMs = 0;
  loafs = [];
  byComponent.clear();
  slowTimers.clear();
  tooltipOwners.clear();
  shownMs = null;
  const start = performance.now();
  await body();
  while (performance.now() - stats.lastCommit < quietMs) await sleep(50);
  const result = {
    name,
    shownMs,
    wallMs: Math.round(stats.lastCommit - start),
    commits: stats.commits,
    renderMs: Math.round(stats.renderMs),
    maxCommitMs: round(stats.maxCommitMs),
    slowFrames: frames.slow,
    worstFrameMs: Math.round(frames.worstMs),
    longTaskMs: Math.round(longTaskMs),
    ...attribution(),
    timers: topTimers(),
    appRenders: appRenders(),
    tooltipOwners: topTooltipOwners(),
    components: topComponents(),
    chain: countsOf(["App", "Chat", "ChatImpl", "CheckpointRail", "PinnedSummary", "Sidebar", "WindowToolbar", "Rail", "TurnBlock", "EventRow", "AssistantMessage", "MarkdownImpl", "Streamdown", "ChatSessionProvider", "Transcript", "TurnList"]),
  };
  report(result);
  return result;
}

// ── cases ─────────────────────────────────────────────────────────────────────

const byLength = [...index].sort((a, b) => logs.get(b.sessionId)!.length - logs.get(a.sessionId)!.length);

function row(sessionId: string): HTMLElement | null {
  const title = index.find((i) => i.sessionId === sessionId)?.title ?? "";
  const rows = [...document.querySelectorAll<HTMLElement>("aside [role=button]")];
  return rows.find((el) => el.textContent?.includes(title)) ?? null;
}

async function showAll() {
  // Each press reveals one more batch, so press until none is left.
  for (let round = 0; round < 30; round++) {
    const more = [...document.querySelectorAll<HTMLElement>("aside button, aside [role=button]")]
      .filter((el) => el.textContent?.trim() === "Show more");
    if (more.length === 0) break;
    more.forEach((el) => el.click());
    await sleep(150);
  }
  await sleep(150);
}

async function open(sessionId: string) {
  if (!row(sessionId)) await showAll();
  const el = row(sessionId);
  if (!el) throw new Error(`no sidebar row for ${sessionId}`);
  el.click();
}

/// Opens the session whose log is nearest `events` long, cold.
async function openLong(events = 400) {
  await showAll();
  const pick = index.filter((i) => row(i.sessionId)).sort(
    (a, b) => Math.abs(logs.get(a.sessionId)!.length - events) - Math.abs(logs.get(b.sessionId)!.length - events),
  )[0];
  return measure(`open ${logs.get(pick.sessionId)!.length}-event session`, () => openShown(pick.sessionId));
}

/// What the reader waits for: from the click to the newest reply on screen.
/// Written onto the next `measure` result as `shownMs`.
let shownMs: number | null = null;

/// Clicks a session's row and resolves once its newest main-thread reply is
/// drawn, or after 5s with `shownMs` left null.
async function openShown(sessionId: string) {
  const events = logs.get(sessionId) ?? [];
  const last = [...events].reverse().find((e) => e.payload.type === "assistant_text" && !e.subagent);
  const snippet = last && prose((last.payload as { text: string }).text);
  shownMs = null;
  const start = performance.now();
  await open(sessionId);
  if (!snippet) return;
  while (performance.now() - start < 5000) {
    await new Promise((r) => requestAnimationFrame(r));
    if (document.body.textContent?.includes(snippet)) {
      shownMs = Math.round(performance.now() - start);
      return;
    }
  }
}

/// Every loaded session's open time while `count` others stream off screen.
async function openWhileBusy(count = 6, seconds = 12) {
  await showAll();
  const candidates = byLength.filter((i) => logs.get(i.sessionId)!.length >= 100 && row(i.sessionId));
  const live = candidates.slice(0, count);
  for (const item of live) await emit("session_status", { sessionId: item.sessionId, status: "in_progress", modified: null });
  const until = performance.now() + seconds * 1000;
  const running = Promise.all(live.map((item) => replay(item, until)));
  const others = candidates.slice(count, count + 6);
  const shown: number[] = [];
  for (const item of others) {
    await measure(`open while ${count} stream`, () => openShown(item.sessionId), 200);
    if (shownMs != null) shown.push(shownMs);
  }
  await running;
  report({ name: `open while ${count} stream: shown`, shown });
}

let seq = 1_000_000;

/// One session's replay: its log from the middle on, each assistant text
/// streamed as deltas first, the way the CLI sends it.
async function replay(item: SessionIndexItem, until: number) {
  const events = logs.get(item.sessionId)!;
  let i = Math.floor(events.length / 2);
  while (performance.now() < until && i < events.length) {
    const source = events[i++];
    const kind = source.payload.type;
    if (kind === "permission_requested" || kind === "questions_asked") continue;
    const event = { ...source, id: crypto.randomUUID(), seq: ++seq, ts: new Date().toISOString() } as AgentEvent;
    if (kind === "assistant_text" && "block" in source.payload && source.payload.block) {
      const block = source.payload.block;
      const text = source.payload.text;
      const base = { id: "", sessionId: item.sessionId, harness: item.harness, seq: 0, ts: "", turnId: null, subagent: null };
      await emit("agent_event", { ...base, payload: { type: "delta", delta: "block_start", block, blockType: { type: "text" } } });
      for (let at = 0; at < Math.min(text.length, 600) && performance.now() < until; at += 24) {
        await sleep(40);
        await emit("agent_event", { ...base, payload: { type: "delta", delta: "text_delta", block, text: text.slice(at, at + 24) } });
      }
    } else {
      await sleep(150);
    }
    await emit("agent_event", event);
    if (kind === "assistant_text" && !source.subagent) lastText.set(item.sessionId, (source.payload as { text: string }).text);
  }
}

/// The newest assistant text each replayed session was sent, for `backlogCheck`.
const lastText = new Map<string, string>();
let lastLive: SessionIndexItem[] = [];

/// A run of plain prose from `text`, which markdown draws as typed.
function prose(text: string): string | null {
  const runs = text.match(/[A-Za-z][A-Za-z ,]{28,}/g);
  return runs ? runs.sort((a, b) => b.length - a.length)[0].slice(0, 28) : null;
}

/// Off-screen sessions' events wait in a backlog; selecting one must draw them
/// in its first frame. While six stream, opens each background one in turn and
/// checks the newest text it was sent is on screen two frames later — well
/// inside the backlog's own flush interval.
async function backlogCheck() {
  const running = stream(6, 14);
  await sleep(8000);
  const checks: string[] = [];
  for (const item of lastLive.slice(1)) {
    const text = lastText.get(item.sessionId);
    const snippet = text && prose(text);
    if (!snippet) {
      checks.push(`skip ${item.title.slice(0, 24)}: no prose sent yet`);
      continue;
    }
    await open(item.sessionId);
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const shown = document.querySelector("main, [role=main]")?.textContent ?? document.body.textContent ?? "";
    checks.push(`${shown.includes(snippet) ? "pass" : "FAIL"} ${item.title.slice(0, 24)}: "${snippet}"`);
    await sleep(600);
  }
  await running;
  report({ name: "backlog check", checks });
}

/// `count` sessions streaming at once for `seconds`, the longest one in view.
async function stream(count = 6, seconds = 10) {
  await showAll();
  const live = byLength.filter((i) => logs.get(i.sessionId)!.length >= 100 && row(i.sessionId)).slice(0, count);
  lastLive = live;
  for (const item of [...live].reverse()) {
    await open(item.sessionId);
    await sleep(800);
  }
  for (const item of live) await emit("session_status", { sessionId: item.sessionId, status: "in_progress", modified: null });
  await sleep(500);
  return measure(`stream ${count} sessions ${seconds}s`, async () => {
    const until = performance.now() + seconds * 1000;
    await Promise.all(live.map((item) => replay(item, until)));
  });
}

/// The wait drawn under a running turn, which lives outside the event log: a
/// thinking block opens it, its token count ticks, the turn's end clears it.
/// Run on the session in view, then on one off screen brought into view.
async function workingCheck() {
  await showAll();
  const [shown, hidden] = byLength.filter((i) => row(i.sessionId)).slice(0, 2);
  const checks: string[] = [];
  const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const text = () => document.body.textContent ?? "";
  const send = (item: SessionIndexItem, payload: unknown) =>
    emit("agent_event", {
      id: crypto.randomUUID(), sessionId: item.sessionId, harness: item.harness, seq: ++seq,
      ts: new Date().toISOString(), turnId: null, subagent: null, payload,
    });
  const usage = (reasoningTokens: number) => ({
    type: "usage_update", inputTokens: null, outputTokens: null, cachedInputTokens: null, cacheWriteTokens: null,
    reasoningTokens, totalTokens: null, costUsd: null, contextWindow: null, model: null, perModel: [],
  });
  const think = (item: SessionIndexItem) =>
    send(item, { type: "delta", delta: "block_start", block: { index: 0 }, blockType: { type: "thinking" } });
  const check = (label: string, ok: boolean) => checks.push(`${ok ? "pass" : "FAIL"} ${label}`);

  await open(hidden.sessionId);
  await sleep(600);
  await open(shown.sessionId);
  await sleep(600);
  for (const item of [shown, hidden]) await emit("session_status", { sessionId: item.sessionId, status: "in_progress", modified: null });

  await think(shown);
  await send(shown, usage(4321));
  await frame();
  check("in view: tokens drawn", text().includes("4.3k tokens"));
  await send(shown, usage(8765));
  await frame();
  check("in view: tokens tick", text().includes("8.8k tokens"));

  await think(hidden);
  await send(hidden, usage(2468));
  await frame();
  check("off screen: not drawn here", !text().includes("2.5k tokens"));
  await open(hidden.sessionId);
  await sleep(300);
  check("off screen: drawn on opening", text().includes("2.5k tokens"));

  await send(hidden, { type: "turn_completed", status: "completed", stopReason: null, finalText: null, usage: null, durationMs: null });
  await frame();
  check("cleared by the turn's end", !text().includes("2.5k tokens"));
  for (const item of [shown, hidden]) await emit("session_status", { sessionId: item.sessionId, status: "idle", modified: null });
  report({ name: "working check", checks });
  return checks;
}

/// The longest session opened and left alone, then scrolled through: how long
/// the transcript takes to settle, what it leaves mounted, and what a scroll
/// from bottom to top and back costs per frame.
async function longChat() {
  await showAll();
  const item = byLength.find((i) => row(i.sessionId))!;
  const events = logs.get(item.sessionId)!.length;
  pagesRead = 0;
  const start = performance.now();
  const opened = await measure(`long chat: open ${events}-event session`, () => openShown(item.sessionId), 300);

  // Settled once no turn has mounted and no page been read for two seconds.
  const turnsNow = () => document.querySelectorAll("[data-turn]").length;
  let last = turnsNow();
  let lastPages = pagesRead;
  let still = performance.now();
  Object.assign(frames, { count: 0, slow: 0, worstMs: 0 });
  loafs = [];
  while (performance.now() - still < 2000 && performance.now() - start < 120_000) {
    await sleep(250);
    if (turnsNow() !== last || pagesRead !== lastPages) {
      last = turnsNow();
      lastPages = pagesRead;
      still = performance.now();
    }
  }
  const settle = {
    settledMs: Math.round(still - start),
    pagesRead,
    turnsMounted: last,
    domNodes: document.querySelectorAll("*").length,
    heapMb: Math.round(((performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? 0) / 1e6),
    slowFrames: frames.slow,
    worstFrameMs: Math.round(frames.worstMs),
    ...attribution(),
  };

  // The transcript's scroller: the tallest scrollable element holding turns.
  const scroller = [...document.querySelectorAll<HTMLElement>("*")]
    .filter((el) => el.scrollHeight > el.clientHeight + 100 && el.querySelector("[data-turn]") && getComputedStyle(el).overflowY !== "visible")
    .sort((a, b) => b.scrollHeight - a.scrollHeight)[0];
  const gaps: number[] = [];
  if (scroller) {
    const step = Math.round(scroller.clientHeight * 0.8);
    let prev = performance.now();
    const frame = () => new Promise<void>((r) => requestAnimationFrame(() => {
      const now = performance.now();
      gaps.push(now - prev);
      prev = now;
      r();
    }));
    loafs = [];
    for (let guard = 0; scroller.scrollTop > 0 && guard < 5000; guard++) {
      scroller.scrollTop -= step;
      await frame();
    }
    for (let guard = 0; scroller.scrollTop + scroller.clientHeight < scroller.scrollHeight - 1 && guard < 5000; guard++) {
      scroller.scrollTop += step;
      await frame();
    }
  }
  const sorted = [...gaps].sort((a, b) => a - b);
  const pct = (p: number) => Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0);
  const scroll = {
    scrollHeightPx: scroller?.scrollHeight ?? 0,
    frames: gaps.length,
    p50Ms: pct(0.5),
    p95Ms: pct(0.95),
    worstMs: Math.round(sorted.at(-1) ?? 0),
    over50: gaps.filter((g) => g > 50).length,
    scrollLongFrameMs: loafs.reduce((n, f) => n + f.duration, 0),
  };
  const result = { name: `long chat ${events} events`, shownMs: opened.shownMs, settle, scroll };
  report(result);
  return result;
}

/// `count` loaded sessions streaming while the reader looks at another, idle
/// one: what agents working in the background cost the screen in front of you.
/// Ideally nothing — none of it is drawn.
async function background(count = 6, seconds = 10) {
  await showAll();
  const candidates = byLength.filter((i) => logs.get(i.sessionId)!.length >= 100 && row(i.sessionId));
  const live = candidates.slice(0, count);
  const idle = candidates[count] ?? byLength.find((i) => !live.includes(i) && row(i.sessionId))!;
  for (const item of live) {
    await open(item.sessionId);
    await sleep(800);
  }
  await open(idle.sessionId);
  await sleep(800);
  for (const item of live) await emit("session_status", { sessionId: item.sessionId, status: "in_progress", modified: null });
  await sleep(500);
  return measure(`background ${count} sessions ${seconds}s`, async () => {
    const until = performance.now() + seconds * 1000;
    await Promise.all(live.map((item) => replay(item, until)));
  });
}

/// Clicks the control a reader would, by its accessible name.
function press(label: string) {
  const el =
    document.querySelector<HTMLElement>(`[aria-label="${label}"]`) ??
    [...document.querySelectorAll<HTMLElement>("button, [role=button]")].find((b) => b.textContent?.trim() === label);
  if (!el) throw new Error(`no control named ${label}`);
  el.click();
}

type Trace = {
  frames: { name?: string; resourceId?: number; line?: number }[];
  resources: string[];
  stacks: { frameId: number; parentId?: number }[];
  samples: { stackId?: number }[];
};

/// Runs `body` under the JS Self-Profiling API and answers the functions with
/// the most samples, self and inclusive. Needs the page served with
/// `Document-Policy: js-profiling`, which `vite.probe.config.ts`'s preview sends.
async function profile(body: () => Promise<unknown>, top = 30) {
  const Ctor = (window as unknown as { Profiler?: new (o: object) => { stop(): Promise<Trace> } }).Profiler;
  if (!Ctor) throw new Error("no JS Self-Profiling here: serve the page with Document-Policy: js-profiling");
  const profiler = new Ctor({ sampleInterval: 1, maxBufferSize: 200_000 });
  await body();
  const trace = await profiler.stop();
  const label = (id: number) => {
    const f = trace.frames[id];
    const file = f.resourceId == null ? "" : trace.resources[f.resourceId].split("/").pop()?.split("?")[0];
    return `${f.name || "(anon)"} ${file}:${f.line ?? ""}`;
  };
  const self = new Map<string, number>();
  const total = new Map<string, number>();
  let busy = 0;
  for (const s of trace.samples) {
    if (s.stackId == null) continue;
    busy++;
    let at: number | undefined = s.stackId;
    const seen = new Set<string>();
    const leaf = label(trace.stacks[at].frameId);
    self.set(leaf, (self.get(leaf) ?? 0) + 1);
    while (at != null) {
      const name = label(trace.stacks[at].frameId);
      if (!seen.has(name)) total.set(name, (total.get(name) ?? 0) + 1);
      seen.add(name);
      at = trace.stacks[at].parentId;
    }
  }
  const rank = (m: Map<string, number>) => [...m].sort((a, b) => b[1] - a[1]).slice(0, top).map(([n, c]) => `${c} ${n}`);
  const result = { name: "profile", busySamples: busy, self: rank(self), inclusive: rank(total) };
  report(result);
  return result;
}

/// Every case once, in an order where each starts from where the last left off.
async function baseline() {
  const first = await openLong(400);
  const firstId = index.find((i) => first.name.includes(`${logs.get(i.sessionId)!.length}-event`))!.sessionId;
  await openLong(3000);
  await measure("switch back to 400 (loaded)", () => openShown(firstId));
  await measure("panel Changes", () => press("Changes"));
  await measure("panel Changes closed", () => press("Changes"));
  await measure("pinned summary", () => press("Toggle pinned summary"));
  await measure("panel Spaces", () => press("Spaces"));
  await measure("Home", () => press("Home"));
  await stream(1);
  await stream(6);
  await background(6);
  console.info("[render-perf] summary", JSON.stringify(results.map((r) => {
    const { name, wallMs, commits, renderMs, worstFrameMs, longFrameMs } = r as Record<string, number>;
    return { name, wallMs, commits, renderMs, worstFrameMs, longFrameMs };
  })));
}

// ── page ──────────────────────────────────────────────────────────────────────

const results: unknown[] = [];
const panel = document.createElement("div");
panel.style.cssText =
  "position:fixed;right:8px;bottom:8px;z-index:99999;width:380px;max-height:60vh;overflow:auto;" +
  "background:#111;color:#eee;font:11px/1.4 ui-monospace,monospace;padding:8px;border-radius:8px;opacity:.92";
document.body.append(panel);

function draw() {
  panel.innerHTML = "";
  const buttons = document.createElement("div");
  for (const [label, run] of [
    ["Open 400", () => openLong(400)],
    ["Open 3000", () => openLong(3000)],
    ["Stream 1", () => stream(1)],
    ["Stream 6", () => stream(6)],
    ["Background 6", () => background(6)],
    ["Open while busy", () => openWhileBusy(6)],
    ["Working check", () => workingCheck()],
    ["Long chat", () => longChat()],
    ["Baseline", () => baseline()],
    ["Backlog check", () => backlogCheck()],
  ] as const) {
    const b = document.createElement("button");
    b.textContent = label;
    b.style.cssText = "margin:0 4px 6px 0;padding:2px 6px;background:#333;color:#eee;border-radius:4px";
    b.onclick = () => void run();
    buttons.append(b);
  }
  const pre = document.createElement("pre");
  pre.textContent = JSON.stringify({ results, unknownCommands: Object.fromEntries(unknown) }, null, 1);
  panel.append(buttons, pre);
}

function report(result: unknown) {
  results.push(result);
  console.info("[render-perf]", JSON.stringify(result));
  draw();
}

Object.assign(window, { perf: { measure, profile, open, openLong, openWhileBusy, workingCheck, longChat, stream, background, press, baseline, backlogCheck, results, unknown, index, logs } });

// After the mock: the app's modules reach for Tauri as they load.
const { default: App } = await import("@/App");
ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <Profiler id="app" onRender={onRender}>
    <App />
  </Profiler>,
);
draw();
void measure("startup", () => {}, 1500).then((r) => (r.wallMs = Math.round(stats.lastCommit - t0)));
