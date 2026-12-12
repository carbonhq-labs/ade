import React from "react";
import ReactDOM from "react-dom/client";
import { CanvasLibrary, CanvasTabs } from "@/components/canvases/CanvasLibrary";
import { TooltipProvider } from "@/components/ui/tooltip";
import DemoThemeBar from "@/demo/ThemeBar";
import { useCanvasLibrary } from "@/hooks/useCanvasLibrary";
import { canvasKey, type CanvasFile } from "@/lib/canvasFile";
import type { Project } from "@/types/events";
import "../App.css";

/// The canvas library over real canvases, to time what a large one costs (#400): the
/// dashboard, opening a canvas to its board painted, switching its pages, and switching
/// between open canvases. Copy canvases in first, biggest first:
///   node scripts/canvas-perf-fixtures.mjs <project> [count]
/// The file is answered gzipped, as the server answers it. Build it in production mode with
/// `vite.perf.config.ts`, and serve the cache beside it as `?fixtures=`.

const CACHE = new URLSearchParams(location.search).get("fixtures") ?? "/node_modules/.cache/canvas-perf";
const project = "/Users/demo/carbon";
const projects: Project[] = [{ name: "carbon", path: project, folders: [], icon: null, color: null, pinned: false, space: null, lastSelected: "" } as unknown as Project];
const names: string[] = await fetch(`${CACHE}/index.json`).then((r) => r.json());
const day = 86_400_000;
const gzipped = new Map<string, Promise<string>>();

/// The file as the server sends it when asked for gzip: `gzip:` and the base64 of its bytes.
function gzip(name: string) {
  let found = gzipped.get(name);
  if (!found) {
    found = (async () => {
      const response = await fetch(`${CACHE}/${encodeURIComponent(name)}.canvas.json`);
      const bytes = new Uint8Array(await new Response(response.body!.pipeThrough(new CompressionStream("gzip"))).arrayBuffer());
      let binary = "";
      for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return "gzip:" + btoa(binary);
    })();
    gzipped.set(name, found);
  }
  return found;
}
const reads = { count: 0 };
// Compressed up front, so no timing below pays for the stand-in server's work.
await Promise.all(names.map(gzip));

(window as unknown as { __TAURI_EVENT_PLUGIN_INTERNALS__: unknown }).__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
(window as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = {
  transformCallback: () => 1,
  invoke: async (outer: string, outerArgs: Record<string, unknown>) => {
    const wrapped = outer === "server_invoke";
    const cmd = wrapped ? (outerArgs.cmd as string) : outer;
    const args = (wrapped ? outerArgs.args : outerArgs) as Record<string, unknown>;
    if (cmd === "canvas_library")
      return { folders: [], canvases: names.map((name, i) => ({ folder: "", name, modified: Date.now() - (i + 1) * day, archived: false })) };
    if (cmd === "read_canvas_document") {
      const name = String(args.name);
      if (!names.includes(name)) throw Error("No such canvas.");
      reads.count++;
      const raw = await gzip(name);
      return args.includePreview ? { content: raw, preview: "" } : raw;
    }
    if (cmd === "save_canvas_document" || cmd === "save_canvas_document_gzip") return null;
    if (cmd === "list_servers" || cmd === "list_session_index_items") return [];
    if (cmd.startsWith("plugin:event|")) return 1;
    return null;
  },
};

// ── measuring ─────────────────────────────────────────────────────────────────

const frames = { slow: 0, worstMs: 0 };
let lastFrame = performance.now();
const tick = (now: number) => {
  const gap = now - lastFrame;
  lastFrame = now;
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

/// Resets the counters, runs `body`, waits `settleMs`, and reports what the frames paid.
async function measure(name: string, body: () => Promise<Record<string, unknown> | void>, settleMs = 1500) {
  Object.assign(frames, { slow: 0, worstMs: 0 });
  loafs = [];
  const before = reads.count;
  const start = performance.now();
  const extra = (await body()) ?? {};
  const wallMs = Math.round(performance.now() - start);
  await sleep(settleMs);
  const byScript = new Map<string, number>();
  for (const f of loafs) for (const s of f.scripts) byScript.set(s.fn, (byScript.get(s.fn) ?? 0) + s.ms);
  const result = {
    name,
    ...extra,
    wallMs,
    reads: reads.count - before,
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

async function until(test: () => boolean, timeoutMs = 120_000) {
  const start = performance.now();
  while (!test()) {
    if (performance.now() - start > timeoutMs) throw new Error("timed out");
    await new Promise((r) => requestAnimationFrame(r));
  }
  return Math.round(performance.now() - start);
}

let library: ReturnType<typeof useCanvasLibrary> | null = null;
const file = (name: string): CanvasFile => ({ project, folder: "", name });

/// The board of `name` with layers drawn on it, rather than "Opening canvas…".
function board(name: string) {
  const root = document.querySelector<HTMLElement>(`[data-canvas-key="${CSS.escape(canvasKey(file(name)))}"]`);
  if (!root || root.querySelector(".cs-load")) return null;
  const layers = root.querySelectorAll(".cs-stage [data-layer]").length;
  return layers ? { layers } : null;
}

/// Opens `name` (a tab if it has none) and times it to its board drawn.
async function open(name = names[0]) {
  return measure(`open ${name}`, async () => {
    const t = performance.now();
    library!.open(file(name));
    await until(() => !!board(name));
    return { shownMs: Math.round(performance.now() - t), ...board(name) };
  });
}

/// Switches to `name`'s tab, already open, and times it to its board drawn.
async function switchTo(name: string) {
  return measure(`switch to ${name}`, async () => {
    const t = performance.now();
    library!.select(canvasKey(file(name)));
    await until(() => !!board(name));
    return { shownMs: Math.round(performance.now() - t), ...board(name) };
  });
}

/// Steps through the open canvas's pages by its page list, then back to the first.
async function pages() {
  const buttons = () => [...document.querySelectorAll<HTMLButtonElement>(".cs-nav button.ce-page-name")];
  const list = buttons().map((b) => b.textContent?.trim() ?? "");
  const out = [];
  for (const label of [...list.slice(1), list[0]]) {
    out.push(await measure(`page ${label}`, async () => {
      const t = performance.now();
      const button = buttons().find((b) => b.textContent?.trim() === label)!;
      button.click();
      await until(() => button.getAttribute("aria-current") === "page" && !!document.querySelector(".cs-stage [data-layer]"));
      await new Promise((r) => requestAnimationFrame(r));
      return { shownMs: Math.round(performance.now() - t), layers: document.querySelectorAll(".cs-stage [data-layer]").length };
    }));
  }
  return out;
}

/// Opens the page named `label` in the open canvas.
async function page(label: string) {
  const button = [...document.querySelectorAll<HTMLButtonElement>(".cs-nav button.ce-page-name")].find((b) => b.textContent?.trim() === label);
  if (!button) throw Error(`no page ${label}`);
  button.click();
  await until(() => button.getAttribute("aria-current") === "page");
  await sleep(500);
}

/// Frame gaps while `step` runs once per frame `count` times: what a hand's pan or zoom feels like.
async function gesture(name: string, count: number, step: (i: number) => void) {
  return measure(name, async () => {
    // A title a script outside can poll, to read the CPU the page's process spent on the gesture.
    document.title = `run ${name}`;
    await sleep(600);
    const gaps: number[] = [];
    // A frame's own work: from its animation callbacks to the next task, which runs once the
    // browser has styled, laid out, composited and painted it. Frame gaps also count the wait.
    const work: number[] = [];
    const zooms: number[] = [];
    const channel = new MessageChannel();
    let last = performance.now();
    for (let i = 0; i < count; i++) {
      step(i);
      const start = await new Promise<number>((r) => requestAnimationFrame(() => r(performance.now())));
      await new Promise<void>((r) => {
        channel.port1.onmessage = () => r();
        channel.port2.postMessage(0);
      });
      work.push(performance.now() - start);
      zooms.push(+(/scale\(([^)]+)\)/.exec(document.querySelector<HTMLElement>(".cs-world")?.style.transform ?? "")?.[1] ?? 0));
      gaps.push(start - last);
      last = start;
    }
    const byWork = [...work].sort((a, b) => a - b);
    await sleep(300);
    document.title = `ran ${name}`;
    await sleep(600);
    const sorted = [...gaps].sort((a, b) => a - b);
    const total = gaps.reduce((n, g) => n + g, 0);
    return {
      fps: Math.round((gaps.length / total) * 1000),
      p50Ms: Math.round(sorted[gaps.length >> 1]),
      p95Ms: Math.round(sorted[Math.floor(gaps.length * 0.95)]),
      workP50Ms: +byWork[work.length >> 1].toFixed(1),
      workP90Ms: +byWork[Math.floor(work.length * 0.9)].toFixed(1),
      layersDrawn: document.querySelectorAll(".cs-stage [data-layer]").length,
      // Per frame, with `?series`: the work and the zoom it drew, to tell which steps cost.
      ...(new URLSearchParams(location.search).has("series") && { series: work.map((w, i) => `${Math.round(w)}@${+zooms[i].toFixed(3)}`).join(" ") }),
    };
  }, 800);
}

function boardPoint() {
  const el = document.querySelector<HTMLElement>(".cs-board")!;
  const r = el.getBoundingClientRect();
  return { el, x: r.left + r.width * 0.45, y: r.top + r.height * 0.45 };
}
const wheel = (init: WheelEventInit) => {
  const { el, x, y } = boardPoint();
  el.dispatchEvent(new WheelEvent("wheel", { clientX: x, clientY: y, bubbles: true, cancelable: true, ...init }));
};

/// Pans a circle with the wheel, then pinches out to the floor and back, then flicks the wheel zoom.
async function camera() {
  // `?far` runs only the zoomed-out gestures, for quick comparisons where the cost lives.
  const far = new URLSearchParams(location.search).has("far");
  if (!far) await gesture("pan", 120, (i) => wheel({ deltaX: Math.cos(i / 10) * 40, deltaY: Math.sin(i / 10) * 40 }));
  if (!far) await gesture("pinch zoom", 120, (i) => wheel({ ctrlKey: true, deltaY: i % 60 < 30 ? 8 : -8 }));
  if (!far) await gesture("wheel zoom", 60, (i) => wheel({ ctrlKey: true, deltaY: i % 30 < 15 ? 60 : -60 }));
  // The same zoomed out to where most of a large page is on screen, which is where it costs.
  for (let i = 0; i < 9; i++) wheel({ ctrlKey: true, deltaY: 60 });
  await sleep(1000);
  await gesture("far pan", 120, (i) => wheel({ deltaX: Math.cos(i / 10) * 40, deltaY: Math.sin(i / 10) * 40 }));
  await gesture("far pinch", 60, (i) => wheel({ ctrlKey: true, deltaY: i % 30 < 15 ? 8 : -8 }));
}

/// What one camera step costs the main thread: steps run back to back, each forced through style,
/// layout and the compositor by a read of the board's box. Paint is left out; frame gaps hold it.
async function stepCost() {
  const { el } = boardPoint();
  const out: Record<string, number> = {};
  for (const [name, step] of [
    ["pan", (i: number) => wheel({ deltaX: Math.cos(i / 10) * 40, deltaY: Math.sin(i / 10) * 40 })],
    ["zoom", (i: number) => wheel({ ctrlKey: true, deltaY: i % 60 < 30 ? 8 : -8 })],
  ] as const) {
    document.title = `run step ${name}`;
    // Long enough for a sampler started on the title to be running.
    await sleep(1500);
    const t = performance.now();
    for (let i = 0; i < 120; i++) {
      step(i);
      el.getBoundingClientRect();
    }
    out[name] = +((performance.now() - t) / 120).toFixed(2);
    document.title = `ran step ${name}`;
    await sleep(300);
  }
  // The world's transform written straight, past the editor: what WebKit alone charges a move.
  const world = document.querySelector<HTMLElement>(".cs-world")!;
  const before = world.style.transform;
  const m = new DOMMatrix(getComputedStyle(world).transform);
  for (const [name, at] of [
    ["raw translate", (i: number) => `translate(${m.e + (i % 20)}px, ${m.f}px) scale(${m.a})`],
    ["raw scale", (i: number) => `translate(${m.e}px, ${m.f}px) scale(${m.a * (1 + (i % 20) / 200)})`],
  ] as const) {
    await sleep(300);
    const t = performance.now();
    for (let i = 0; i < 120; i++) {
      world.style.transform = at(i);
      el.getBoundingClientRect();
    }
    out[name] = +((performance.now() - t) / 120).toFixed(2);
  }
  world.style.transform = before;
  report({ name: "ms per camera step", ...out });
}

/// The largest canvas's busiest page, panned and zoomed.
async function cameraOnLargest() {
  await open(names[0]);
  const counts = [...document.querySelectorAll<HTMLButtonElement>(".cs-nav button.ce-page-name")].map((b) => b.textContent?.trim() ?? "");
  await page(new URLSearchParams(location.search).get("page") ?? counts[1] ?? counts[0]);
  await camera();
}

/// Pans then pinches by writing transforms straight, once a frame, for a sampler to watch:
/// `?move=world` moves the world as the editor does, `?move=layers` moves the layers themselves
/// with the world still, held by a paused animation of `translate` rather than of `transform`.
async function holdOnLargest() {
  await open(names[0]);
  const counts = [...document.querySelectorAll<HTMLButtonElement>(".cs-nav button.ce-page-name")].map((b) => b.textContent?.trim() ?? "");
  await page(counts[1] ?? counts[0]);
  const world = document.querySelector<HTMLElement>(".cs-world")!;
  const layers = world.querySelector<HTMLElement>(".cs-layers")!;
  const overlays = document.querySelector<HTMLElement>(".cs-overlays")!;
  const m = new DOMMatrix(getComputedStyle(world).transform);
  const onLayers = new URLSearchParams(location.search).get("move") === "layers";
  document.head.append(Object.assign(document.createElement("style"), { textContent: "@keyframes probe-hold { from, to { translate: 0px } }" }));
  if (onLayers) {
    world.style.transform = "none";
    layers.style.animation = "probe-hold 1s paused";
  }
  const put = (x: number, y: number, z: number) => {
    const t = `translate(${x}px, ${y}px) scale(${z})`;
    (onLayers ? layers : world).style.transform = t;
    overlays.style.transform = t;
  };
  put(m.e, m.f, m.a);
  await sleep(1000);
  for (const [name, at] of [
    ["pan", (i: number) => [m.e + Math.cos(i / 10) * 200, m.f + Math.sin(i / 10) * 200, m.a]],
    ["pinch zoom", (i: number) => [m.e, m.f, m.a * Math.exp(((i % 60 < 30 ? i % 60 : 60 - (i % 60)) - 15) / 20)]],
  ] as const) {
    await gesture(name, 150, (i) => put(...(at(i) as [number, number, number])));
  }
}

/// The same page, timed step by step rather than by frames.
async function stepsOnLargest() {
  await open(names[0]);
  const counts = [...document.querySelectorAll<HTMLButtonElement>(".cs-nav button.ce-page-name")].map((b) => b.textContent?.trim() ?? "");
  await page(new URLSearchParams(location.search).get("page") ?? counts[1] ?? counts[0]);
  await stepCost();
}

/// Times a raw world move with each `?rules=` CSS rule (a JSON list) in turn, in one load and with
/// no rule between them, so a loaded machine slows every variant alike.
async function rulesOnLargest() {
  await open(names[0]);
  const counts = [...document.querySelectorAll<HTMLButtonElement>(".cs-nav button.ce-page-name")].map((b) => b.textContent?.trim() ?? "");
  await page(new URLSearchParams(location.search).get("page") ?? counts[1] ?? counts[0]);
  const rules: string[] = JSON.parse(new URLSearchParams(location.search).get("rules") ?? "[]");
  const { el } = boardPoint();
  const world = document.querySelector<HTMLElement>(".cs-world")!;
  const before = world.style.transform;
  const m = new DOMMatrix(getComputedStyle(world).transform);
  const time = async () => {
    await sleep(400);
    const t = performance.now();
    for (let i = 0; i < 60; i++) {
      world.style.transform = `translate(${m.e + (i % 20)}px, ${m.f}px) scale(${m.a})`;
      el.getBoundingClientRect();
    }
    return (performance.now() - t) / 60;
  };
  const sums = new Map<string, number[]>();
  for (let round = 0; round < 3; round++) {
    for (const rule of ["", ...rules]) {
      const style = document.head.appendChild(Object.assign(document.createElement("style"), { textContent: rule }));
      sums.set(rule || "none", [...(sums.get(rule || "none") ?? []), await time()]);
      style.remove();
    }
  }
  world.style.transform = before;
  const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[xs.length >> 1];
  report({ name: "ms per world move", ...Object.fromEntries([...sums].map(([k, v]) => [k, +median(v).toFixed(2)])) });

  // The same move made by an animation on the layers rather than by the world's style.
  const layers = document.querySelector<HTMLElement>(".cs-world > .cs-layers")!;

  let anim: Animation | null = null;
  const probes: [string, () => void, (i: number) => void][] = [
    ["world, overlays outside", () => {
      layers.style.removeProperty("animation");
      world.after(document.querySelector(".cs-overlays")!);
    }, (i) => {
      world.style.transform = `translate(${m.e + (i % 20)}px, ${m.f}px) scale(${m.a})`;
      document.querySelector<HTMLElement>(".cs-overlays")!.style.transform = world.style.transform;
    }],
    ["layers style", () => {}, (i) => (layers.style.transform = `translate(${i % 20}px, 0px)`)],
    ["layers scale", () => {}, (i) => (layers.style.transform = `scale(${1 + (i % 20) / 100})`)],
    // The layers moved by a wrapper while an inner element holds the paused animation.
    ["wrapper over held", () => {
      const inner = document.createElement("div");
      inner.className = "probe-held";
      inner.style.cssText = "position:absolute;left:0;top:0;animation:cs-hold 1s paused";
      inner.append(...layers.childNodes);
      layers.append(inner);
    }, (i) => (layers.style.transform = `translate(${i % 20}px, 0px) scale(${1 + (i % 20) / 100})`)],
    ["paused setKeyframes", () => {
      anim = layers.animate([{ transform: "translate(0px, 0px)" }, { transform: "translate(0px, 0px)" }], { duration: 1000, fill: "both" });
      anim.pause();
    }, (i) => (anim!.effect as KeyframeEffect).setKeyframes([{ transform: `translate(${i % 20}px, 0px)` }, { transform: `translate(${i % 20}px, 0px)` }])],
    ["paused currentTime", () => {
      anim = layers.animate([{ transform: "translate(0px, 0px)" }, { transform: "translate(1000px, 0px)" }], { duration: 1000, fill: "both" });
      anim.pause();
    }, (i) => (anim!.currentTime = i % 20)],
  ];
  const out: Record<string, number> = {};
  for (const [name, setup, step] of probes) {
    layers.style.animation = "none";
    setup();
    await sleep(400);
    const t = performance.now();
    for (let i = 0; i < 60; i++) {
      step(i);
      el.getBoundingClientRect();
    }
    out[name] = +((performance.now() - t) / 60).toFixed(2);
    (anim as Animation | null)?.cancel();
    anim = null;
    layers.style.removeProperty("transform");
    layers.style.removeProperty("animation");
  }

  report({ name: "ms per layers move", ...out });
}

/// The two largest canvases opened, the first's pages stepped through, then switched between.
async function baseline() {
  await open(names[0]);
  await pages();
  await open(names[1]);
  await switchTo(names[0]);
  await switchTo(names[1]);
  await measure("dashboard", async () => { library!.select(null); await sleep(100); });
  await switchTo(names[0]);
}

type Trace = {
  frames: { name: string; resourceId?: number; line?: number }[];
  resources: string[];
  stacks: { frameId: number; parentId?: number }[];
  samples: { stackId?: number }[];
};

/// Samples `body` with the JS Self-Profiling API and reports the hottest functions.
async function profile(body: () => Promise<unknown>, top = 30) {
  const Ctor = (window as unknown as { Profiler?: new (o: object) => { stop(): Promise<Trace> } }).Profiler;
  if (!Ctor) throw new Error("no JS Self-Profiling here: serve the page with Document-Policy: js-profiling");
  const profiler = new Ctor({ sampleInterval: 1, maxBufferSize: 400_000 });
  await body();
  const trace = await profiler.stop();
  const label = (id: number) => {
    const f = trace.frames[id];
    const where = f.resourceId == null ? "" : trace.resources[f.resourceId].split("/").pop()?.split("?")[0];
    return `${f.name || "(anon)"} ${where}:${f.line ?? ""}`;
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
    ["Open largest", () => open(names[0])],
    ["Pages", () => pages()],
    ["Baseline", () => baseline()],
    ["Pan and zoom", () => cameraOnLargest()],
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
  console.info("[canvas-perf]", JSON.stringify(result));
  draw();
}

function Demo() {
  library = useCanvasLibrary(projects, true);
  return (
    <div className="app-shell relative flex h-screen flex-col bg-background" style={{ "--titlebar-h": "0px" } as React.CSSProperties}>
      <DemoThemeBar />
      <div className="flex h-9 shrink-0 items-center px-2">
        <CanvasTabs library={library} alignX={0} />
      </div>
      <div className="flex min-h-0 flex-1">
        <CanvasLibrary library={library} projects={projects} collapsed={false} controlsOpen visible
          onAttach={() => {}} onSidebarWidth={() => {}} />
      </div>
    </div>
  );
}

// Every run starts from the dashboard with no canvas tabs.
for (const key of Object.keys(localStorage)) if (key.startsWith("ade.canvas") || key.startsWith("carbon.canvas")) localStorage.removeItem(key);
const loadStart = performance.now();
ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <TooltipProvider>
    <Demo />
  </TooltipProvider>,
);
// `?run=<step>` runs a step on load and writes the results into the title, so a script can read
// them out of Safari: WebKit is what the app draws with, and the session browser is Chromium.
const run = new URLSearchParams(location.search).get("run") as "cameraOnLargest" | "stepsOnLargest" | "rulesOnLargest" | "holdOnLargest" | "baseline" | null;
// `?css=` adds a rule to the page, for trying what a style change costs before writing it.
const css = new URLSearchParams(location.search).get("css");
if (css) document.head.append(Object.assign(document.createElement("style"), { textContent: css }));
void until(() => document.querySelectorAll("canvas, img, svg").length > 3 && !!library?.libraries)
  .then(() => report({ name: "dashboard at load", sinceLoadMs: Math.round(performance.now() - loadStart) }))
  .then(async () => {
    if (!run) return;
    await sleep(1000);
    await { cameraOnLargest, stepsOnLargest, rulesOnLargest, holdOnLargest, baseline }[run]();
    // A window title holds about a thousand characters; `?sink=<port>` posts the whole run to a
    // local listener instead, for results that outgrow it.
    const sink = new URLSearchParams(location.search).get("sink");
    if (sink) await fetch(`http://localhost:${sink}`, { method: "POST", body: JSON.stringify(results) }).catch(() => {});
    document.title = "done " + JSON.stringify(results);
  })
  .catch((e) => (document.title = "error " + String(e)));
Object.assign(window, { perf: { measure, profile, open, switchTo, pages, page, camera, cameraOnLargest, stepCost, stepsOnLargest, baseline, results, names, get library() { return library; } } });
draw();
