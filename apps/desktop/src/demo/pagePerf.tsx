import React, { useRef } from "react";
import ReactDOM from "react-dom/client";

import SpaceTabs from "@/components/layout/SpaceTabs";
import SpacesView from "@/components/spaces/SpacesView";
import { TooltipProvider } from "@/components/ui/tooltip";
import DemoThemeBar from "@/demo/ThemeBar";
import { richMarkdownReason } from "@/lib/pageMarkdown";
import { useSpaceTabs } from "@/lib/spaceTabs";
import type { Page, PageSummary } from "@/types/events";
import "../App.css";

/// Spaces over faked Pages built from this repo's own docs, sized 50KB to 600KB, beside
/// a thousand small ones, to time what a large Page costs (#400): the list, opening a
/// Page, switching between two open ones, scrolling, and typing. Results follow the
/// render-perf page's: long frames split into scripts and layout, worst frame, and per
/// keystroke the time to the next painted frame. Build it in production mode with
/// `vite.perf.config.ts`, which emits this page beside render-perf.

const corpus = Object.values(import.meta.glob("../../docs/*.md", { query: "?raw", import: "default", eager: true }) as Record<string, string>);
const docs = corpus.filter((text) => !richMarkdownReason(text));

/// Rich-safe docs joined, repeated past the end of the corpus, until `bytes` long.
function body(bytes: number, marker: string, from = docs) {
  let text = "";
  for (let i = 0; text.length < bytes; i++) text += `${from[i % from.length]}\n\n`;
  return `${text}\n\n${marker}\n`;
}

const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
const store = new Map<string, Page>();
const add = (id: string, title: string, markdown: string, hours: number) =>
  store.set(id, { id, title, markdown, projectPaths: [], revision: 1, created: ago(hours + 1), modified: ago(hours), trashed: false, favorite: false });
const SIZES = { "50k": 50_000, "200k": 200_000, "600k": 600_000 } as const;
for (const [name, bytes] of Object.entries(SIZES)) add(`big-${name}`, `Large ${name}`, body(bytes, `Perf end marker ${name}`), 0);
// A Page the rich editor refuses opens in source mode, a different editor altogether.
add("big-source", "Large source", body(600_000, "Perf end marker source", corpus.filter((text) => richMarkdownReason(text))), 0);
for (let i = 0; i < 1000; i++) add(`small-${i}`, `Small page ${i}`, `# Small page ${i}\n\nA short body.`, 1 + i);

const summary = (page: Page): PageSummary => {
  const { markdown, ...rest } = page;
  return { ...rest, excerpt: markdown.slice(0, 160) };
};

const callbacks = new Map<number, (event: { event: string; payload: unknown }) => void>();
const subscribed = new Map<number, string>();
let nextCallback = 1;
const emit = (event: string, payload: unknown) => subscribed.forEach((name, id) => { if (name === event) callbacks.get(id)?.({ event, payload }); });
const writes = { count: 0, bytes: 0 };

(window as unknown as { __TAURI_EVENT_PLUGIN_INTERNALS__: unknown }).__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
(window as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = {
  transformCallback: (fn: (event: { event: string; payload: unknown }) => void) => { const id = nextCallback++; callbacks.set(id, fn); return id; },
  invoke: async (outer: string, outerArgs: Record<string, unknown>) => {
    const wrapped = outer === "server_invoke";
    const cmd = wrapped ? (outerArgs.cmd as string) : outer;
    const args = (wrapped ? outerArgs.args : outerArgs) as Record<string, unknown>;
    if (cmd === "list_pages") {
      const query = String(args.query ?? "").toLowerCase();
      return [...store.values()].filter((p) => p.trashed === args.trashed && p.title.toLowerCase().includes(query)).map(summary);
    }
    if (cmd === "read_page") {
      const found = store.get(String(args.id));
      if (!found) throw new Error("demo: no such Page");
      return { ...found };
    }
    if (cmd === "update_page") {
      const found = store.get(String(args.id));
      if (!found) throw new Error("demo: no such Page");
      const next = { ...found, ...(args as Partial<Page>), revision: found.revision + 1, modified: new Date().toISOString() };
      writes.count++;
      writes.bytes += next.markdown.length;
      store.set(found.id, next);
      emit("pages_changed", { id: found.id });
      return { ...next };
    }
    if (cmd === "list_page_assets" || cmd === "page_backlinks") return [];
    if (cmd === "page_sync_status") return { page: store.get(String(args.id)), link: null, status: "unlinked", error: null, conflict: null };
    if (cmd === "list_servers") return [];
    if (cmd === "plugin:event|listen") { subscribed.set(Number(args.handler), String(args.event)); return Number(args.handler); }
    if (cmd.startsWith("plugin:event|")) return 1;
    throw new Error(`demo: nothing stubbed for ${cmd}`);
  },
};

// ── measuring ─────────────────────────────────────────────────────────────────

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

type Loaf = { duration: number; layout: number; scripts: { fn: string; ms: number }[] };
let loafs: Loaf[] = [];
try {
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries() as unknown as Array<{
      duration: number; styleAndLayoutStart: number; startTime: number;
      scripts: Array<{ duration: number; sourceFunctionName: string; sourceURL: string; invoker: string }>;
    }>) {
      loafs.push({
        duration: Math.round(entry.duration),
        layout: Math.round(entry.styleAndLayoutStart ? entry.startTime + entry.duration - entry.styleAndLayoutStart : 0),
        scripts: entry.scripts.map((s) => ({ fn: `${s.sourceFunctionName || s.invoker} ${s.sourceURL.split("/").pop()?.split("?")[0] ?? ""}`, ms: Math.round(s.duration) })),
      });
    }
  }).observe({ type: "long-animation-frame", buffered: false });
} catch {
  // WebKit has none; the frame counts still hold.
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const nextPaint = () => new Promise<void>((r) => requestAnimationFrame(() => setTimeout(r, 0)));

/// Resets the counters, runs `body`, and reports what the frames paid.
async function measure(name: string, body: () => Promise<Record<string, unknown> | void>, settleMs = 1200) {
  Object.assign(frames, { count: 0, slow: 0, worstMs: 0 });
  loafs = [];
  const start = performance.now();
  const extra = (await body()) ?? {};
  await sleep(settleMs);
  const byScript = new Map<string, number>();
  for (const f of loafs) for (const s of f.scripts) byScript.set(s.fn, (byScript.get(s.fn) ?? 0) + s.ms);
  const result = {
    name,
    ...extra,
    wallMs: Math.round(performance.now() - start - settleMs),
    slowFrames: frames.slow,
    worstFrameMs: Math.round(frames.worstMs),
    longFrames: loafs.length,
    longFrameMs: loafs.reduce((n, f) => n + f.duration, 0),
    styleLayoutMs: loafs.reduce((n, f) => n + f.layout, 0),
    topScripts: [...byScript].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([fn, ms]) => `${ms}ms ${fn}`),
  };
  report(result);
  return result;
}

async function until(test: () => boolean, timeoutMs = 60_000) {
  const start = performance.now();
  while (!test()) {
    if (performance.now() - start > timeoutMs) throw new Error("timed out");
    await new Promise((r) => requestAnimationFrame(r));
  }
  return Math.round(performance.now() - start);
}

/// The editor showing on screen, rich or source; hidden tabs keep theirs mounted.
function editor(): HTMLElement | null {
  return [...document.querySelectorAll<HTMLElement>(".ProseMirror, textarea[aria-label='Page Markdown']")].find((el) => el.offsetParent !== null) ?? null;
}

function scroller(el: HTMLElement): HTMLElement {
  for (let at = el.parentElement; at; at = at.parentElement) {
    const { overflowY } = getComputedStyle(at);
    if ((overflowY === "auto" || overflowY === "scroll") && at.scrollHeight > at.clientHeight) return at;
  }
  return document.scrollingElement as HTMLElement;
}

type Size = keyof typeof SIZES | "source";

function shows(size: Size) {
  const el = editor();
  const marker = `Perf end marker ${size}`;
  if (el instanceof HTMLTextAreaElement) return el.value.trimEnd().endsWith(marker);
  return !!el && !!el.lastElementChild?.textContent?.includes(marker);
}

function rowButton(title: string): HTMLElement | null {
  return [...document.querySelectorAll<HTMLElement>(".spaces-row button, .spaces-card")].find((b) => b.textContent?.trim().startsWith(title)) ?? null;
}

/// Opens a large Page from the list and times it to its last paragraph on screen.
async function open(size: Size) {
  return measure(`open ${size}`, async () => {
    await until(() => !!rowButton(`Large ${size}`));
    const t = performance.now();
    rowButton(`Large ${size}`)!.click();
    await until(() => shows(size));
    const el = editor();
    return { shownMs: Math.round(performance.now() - t), mode: el instanceof HTMLTextAreaElement ? "source" : "rich", nodes: el?.getElementsByTagName("*").length };
  });
}

function tab(title: string): HTMLElement | null {
  return [...document.querySelectorAll<HTMLElement>("[role=tab], button")].find((b) => b.textContent?.trim() === title) ?? null;
}

/// Switches to an open Page's tab and times it to that Page on screen.
async function switchTo(size: Size) {
  return measure(`switch to ${size}`, async () => {
    const t = performance.now();
    tab(`Large ${size}`)?.click();
    await until(() => shows(size));
    return { shownMs: Math.round(performance.now() - t) };
  });
}

/// Scrolls the open Page top to bottom in screen-sized steps, a frame apart.
async function scroll() {
  return measure("scroll", async () => {
    const box = scroller(editor()!);
    box.scrollTop = 0;
    await nextPaint();
    const gaps: number[] = [];
    let last = performance.now();
    while (box.scrollTop + box.clientHeight < box.scrollHeight - 2) {
      box.scrollTop += box.clientHeight * 0.8;
      await new Promise((r) => requestAnimationFrame(r));
      const now = performance.now();
      gaps.push(now - last);
      last = now;
    }
    gaps.sort((a, b) => a - b);
    return { steps: gaps.length, p95Ms: Math.round(gaps[Math.floor(gaps.length * 0.95)] ?? 0), worstStepMs: Math.round(gaps.at(-1) ?? 0) };
  });
}

/// Types `count` characters at the end of the open Page, one a frame, and reports the
/// time from each keystroke to its frame painting, then what the save afterwards cost.
async function type(count = 30) {
  return measure("type", async () => {
    const el = editor()!;
    el.focus();
    if (el instanceof HTMLTextAreaElement) {
      el.setSelectionRange(el.value.length, el.value.length);
    } else {
      const range = document.createRange();
      range.selectNodeContents(el.lastElementChild!);
      range.collapse(false);
      const selection = getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
    }
    await nextPaint();
    const before = { ...writes };
    const keys: number[] = [];
    for (let i = 0; i < count; i++) {
      const t = performance.now();
      document.execCommand("insertText", false, "abcdefghij"[i % 10]);
      await nextPaint();
      keys.push(performance.now() - t);
    }
    // The editor serializes after a 300ms pause and saves after another.
    await sleep(2500);
    keys.sort((a, b) => a - b);
    return {
      keyP50Ms: Math.round(keys[Math.floor(count / 2)]),
      keyP95Ms: Math.round(keys[Math.floor(count * 0.95)]),
      keyWorstMs: Math.round(keys.at(-1)!),
      saves: writes.count - before.count,
      savedKb: Math.round((writes.bytes - before.bytes) / 1000),
    };
  });
}

/// The list at load, then each large Page opened, scrolled and typed in, then switched between.
async function baseline() {
  for (const size of [...Object.keys(SIZES), "source"] as Size[]) {
    await open(size);
    await scroll();
    await type();
  }
  await switchTo("50k");
  await switchTo("600k");
}

type Trace = {
  frames: { name: string; resourceId?: number; line?: number }[];
  resources: string[];
  stacks: { frameId: number; parentId?: number }[];
  samples: { stackId?: number }[];
};

/// Samples `body` with the JS Self-Profiling API (the perf build's preview sends the
/// header it needs) and reports the hottest functions, by self and inclusive time.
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
  for (const s of trace.samples) {
    if (s.stackId == null) continue;
    const leaf = label(trace.stacks[s.stackId].frameId);
    self.set(leaf, (self.get(leaf) ?? 0) + 1);
    const seen = new Set<string>();
    for (let at: number | undefined = s.stackId; at != null; at = trace.stacks[at].parentId) {
      const name = label(trace.stacks[at].frameId);
      if (!seen.has(name)) total.set(name, (total.get(name) ?? 0) + 1);
      seen.add(name);
    }
  }
  const rank = (m: Map<string, number>) => [...m].sort((a, b) => b[1] - a[1]).slice(0, top).map(([n, c]) => `${c} ${n}`);
  const result = { name: "profile", self: rank(self), inclusive: rank(total) };
  report(result);
  return result;
}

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
    ["Open 50k", () => open("50k")],
    ["Open 200k", () => open("200k")],
    ["Open 600k", () => open("600k")],
    ["Open source", () => open("source")],
    ["Scroll", () => scroll()],
    ["Type", () => type()],
    ["Baseline", () => baseline()],
  ] as const) {
    const b = document.createElement("button");
    b.textContent = label;
    b.style.cssText = "margin:0 4px 6px 0;padding:2px 6px;background:#333;color:#eee;border-radius:4px";
    b.onclick = () => void run();
    buttons.append(b);
  }
  const pre = document.createElement("pre");
  pre.textContent = JSON.stringify(results, null, 1);
  panel.append(buttons, pre);
}

function report(result: unknown) {
  results.push(result);
  console.info("[page-perf]", JSON.stringify(result));
  draw();
}

function Demo() {
  const tabs = useSpaceTabs();
  const closer = useRef<(id: string) => void>(() => {});
  return (
    <TooltipProvider>
      <div className="app-shell relative flex h-screen flex-col bg-background" style={{ "--titlebar-h": "0px" } as React.CSSProperties}>
        <DemoThemeBar />
        <div className="flex h-10 shrink-0 items-center" style={{ "--tabs-lead": "0px" } as React.CSSProperties}>
          <SpaceTabs state={tabs} projects={[]} active onClose={(id) => closer.current(id)} alignX={0} />
        </div>
        <div className="flex min-h-0 flex-1">
          <SpacesView active onSession={() => {}} projects={[]} visibleProjects={null} onClose={() => {}}
            sidebarCollapsed={false} onExpandSidebar={() => {}} peek={false} onPeekHover={() => {}}
            onNavigate={() => {}} closeTabRef={closer} />
        </div>
      </div>
    </TooltipProvider>
  );
}

// Every run starts on one fresh list tab, whatever the last one left open.
localStorage.removeItem("ade.spaceTabs");
const loadStart = performance.now();
ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(<Demo />);
void until(() => !!rowButton("Small page")).then((ms) => report({ name: "list 1003 pages", shownMs: ms, sinceLoadMs: Math.round(performance.now() - loadStart) }));
Object.assign(window, { perf: { measure, profile, open, switchTo, scroll, type, baseline, results, docs: docs.length } });
draw();
