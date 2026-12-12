import { clearAnnotations, readAnnotations } from "@/hooks/useAnnotations";
import { settle } from "@ui-sdk/core/testing";
import { newEffect, newLayer, type Document, type Layer } from "@/components/canvases/document";
import { exportCode } from "@/components/canvases/codeExport";
import { importHtml } from "@/components/canvases/htmlImport";
import { flushCanvasDocument, openCanvasDocument } from "@/components/canvases/useCanvasDocument";
import type { CanvasSdkApi } from "@/components/canvases/sdk/parts";
import { canvasWindowPart, type ViewAction } from "@/lib/canvasWindow";
import type { CanvasFile } from "@/lib/canvasFile";
import { agentBuildsPoster } from "./agentRun";
import { posterLayers } from "./poster";
import { editablePaths } from "@/components/canvases/vectorEdit";
import { degrees as vertexDegrees, networkOf } from "@/components/canvases/vectorNetwork";

type At = { x: number; y: number };

function pointer(el: Element, type: string, x: number, y: number, extra: PointerEventInit = {}) {
  const Kind = type.startsWith("pointer") ? PointerEvent : MouseEvent;
  el.dispatchEvent(
    new Kind(type, {
      bubbles: true,
      cancelable: true,
      composed: true,
      clientX: x,
      clientY: y,
      pointerId: 1,
      pointerType: "mouse",
      isPrimary: true,
      button: 0,
      buttons: /up|click/.test(type) ? 0 : 1,
      ...extra,
    }),
  );
}

/** Presses and moves in ten steps without letting go, so a check can read the board mid-drag. */
async function hold(el: Element, from: At, dx: number, dy: number) {
  pointer(el, "pointerdown", from.x, from.y);
  pointer(el, "mousedown", from.x, from.y);
  await frame();
  for (let i = 1; i <= 10; i++) {
    pointer(el, "pointermove", from.x + (dx * i) / 10, from.y + (dy * i) / 10);
    pointer(el, "mousemove", from.x + (dx * i) / 10, from.y + (dy * i) / 10);
  }
  await frame();
  return async () => {
    pointer(el, "pointerup", from.x + dx, from.y + dy);
    pointer(el, "mouseup", from.x + dx, from.y + dy);
    await frame();
  };
}

/** A pointer drag, since `carbon browser` has no drag verb. */
async function drag(el: Element, from: At, dx: number, dy: number) {
  await (await hold(el, from, dx, dy))();
}

async function click(el: Element, extra: PointerEventInit = {}) {
  const { x, y } = center(el);
  for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) pointer(el, type, x, y, extra);
  await frame();
}

function key(el: EventTarget, k: string, init: KeyboardEventInit = {}, type = "keydown") {
  el.dispatchEvent(new KeyboardEvent(type, { key: k, bubbles: true, cancelable: true, ...init }));
}

const center = (el: Element) => {
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
};

/** A frame, or 50ms where none comes: a browser pane that is not on screen runs no frames. */
const nextFrame = () =>
  new Promise<void>((done) => {
    const late = setTimeout(done, 50);
    requestAnimationFrame(() => {
      clearTimeout(late);
      done();
    });
  });

async function frame() {
  if (document.visibilityState === "visible") return settle();
  await nextFrame();
  await nextFrame();
}

const shown = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)].filter((el) => el.style.display !== "none");

/** The demo's faked file, as the checks reach it: read what is saved, and edit it behind the editor's back. */
export type Disk = {
  read(): Document;
  saves(): number;
  threadCrop(): string;
  /** `seen` tells the session, as the server's `doc_changed` does; unseen, the next save conflicts. */
  edit(apply: (doc: Document) => Document, seen: boolean): Promise<void>;
  /** An agent's preview: `draft` edits it as one `carbon canvas preview layer …` does, `commit` saves it, `drop` cancels it. */
  draft(apply: (doc: Document) => Document, owner?: string): Promise<void>;
  commit(): Promise<void>;
  drop(): Promise<void>;
};

/**
 * Drives every SDK behavior the demo wires through real DOM events and reads the
 * document back, so a regression shows as a FAIL line rather than a feeling.
 */
export async function runChecks({
  doc,
  api,
  disk,
  reopen,
  file,
}: {
  doc: () => Document;
  api: () => CanvasSdkApi;
  disk: Disk;
  reopen: () => Promise<void>;
  file: CanvasFile;
}): Promise<string[]> {
  const out: string[] = [];
  const ok = (name: string, pass: boolean, detail = "") => out.push(`${pass ? "PASS" : "FAIL"} ${name}${detail ? " — " + detail : ""}`);
  const layer = (name: string) => doc().elements.find((l) => l.name === name)!;
  const elOf = (name: string) => document.querySelector(`[data-layer="${layer(name).id}"]`)!;
  const row = (name: string) => [...document.querySelectorAll(".cs-row")].find((r) => r.textContent === name)!;
  // Frames made after the editor opens start closed, as in the app, so a step reaching for
  // their rows opens everything first.
  const openAll = async () => {
    for (const id of new Set(doc().elements.flatMap((l) => (l.parent ? [l.parent] : [])))) api().fold(id, true);
    await frame();
  };
  const zoom = () => parseFloat(getComputedStyle(document.querySelector(".cs-overlays")!).getPropertyValue("--canvas-zoom"));
  const board = document.querySelector(".cs-board")!;
  const button = (label: string) => document.querySelector<HTMLElement>(`[aria-label="${label}"]`)!;
  // `?only=rich` runs the steps whose name holds it, for working on one part without the whole run.
  const only = new URLSearchParams(location.search).get("only");
  const step = async (name: string, run: () => Promise<void>) => {
    if (only && !only.split(",").some((part) => name.includes(part))) return;
    try {
      await run();
    } catch (e) {
      ok(name, false, String(e));
    }
  };
  const selectedNames = () =>
    [...document.querySelectorAll(".cs-layer[data-selected]")].map(
      (el) => doc().elements.find((l) => l.id === el.getAttribute("data-layer"))?.name,
    );
  // Snapping may pull a drop up to its threshold, so drags compare within it.
  const near = (a: number, b: number) => Math.abs(a - b) <= 6 / zoom() + 1;
  let w0 = 0,
    w1 = 0;

  await step("row selects layer", async () => {
    await click(row("Card"));
    ok("row selects layer", selectedNames().join() === "Card", selectedNames().join(", ") || "nothing selected");
  });

  await step("layer folds", async () => {
    const names = () => [...document.querySelectorAll(".cs-rows > .cs-row")].map((r) => r.textContent);
    const fold = (name: string) => row(name).querySelector(".cs-fold")!;
    api().collapseAll();
    await frame();
    ok("collapse all leaves the top level", !names().includes("Title") && names().includes("Home"), names().join(", "));
    await click(fold("Home"));
    ok("a chevron opens its layer without selecting it", names().includes("Title") && selectedNames().join() === "Card", selectedNames().join(", "));
    key(row("Home"), "ArrowLeft");
    await frame();
    ok("← on an open row closes it", !names().includes("Title"), names().join(", "));
    // A group inside Home gives ⌥-click a second level to open; undo takes it away again.
    await click(fold("Home"));
    await click(row("Row 1"));
    await click(row("Row 2"), { shiftKey: true });
    key(board, "g", { metaKey: true, code: "KeyG" });
    await frame();
    api().collapseAll();
    await frame();
    await click(fold("Home"), { altKey: true });
    ok("⌥-click opens everything inside", names().includes("Row 1") && row("Group")?.getAttribute("aria-expanded") === "true", names().join(", "));
    await click(fold("Home"), { altKey: true });
    await click(fold("Home"));
    ok("⌥-click closes everything inside", names().includes("Group") && !names().includes("Row 1"), names().join(", "));
    key(board, "z", { metaKey: true });
    await frame();
    await click(elOf("Title"));
    ok("a pick on the board opens its parent", names().includes("Title") && !!row("Title").hasAttribute("data-selected"), names().join(", "));
    await openAll();
    await click(row("Card"));
  });

  await step("size badge", async () => {
    const size = () => document.querySelector(".cs-selection")!.getAttribute("data-size") ?? "none";
    ok("size badge reads the box", size() === "342 × 180", size());
    await click(row("Icon variants"));
    ok("size badge says Hug", /^[\d.]+ Hug × [\d.]+ Hug$/.test(size()), size());
    await click(row("Card"));
  });

  await step("drag moves layer", async () => {
    const el = elOf("Card");
    const before = { ...layer("Card") };
    const z = zoom();
    await drag(el, center(el), 60, 30);
    const moved = layer("Card");
    ok("drag moves layer", near(moved.x - before.x, 60 / z) && near(moved.y - before.y, 30 / z), `x ${before.x}→${moved.x}, y ${before.y}→${moved.y} at zoom ${z.toFixed(2)}`);
    ok("drag keeps the nested pick", selectedNames().join() === "Card", selectedNames().join(", "));
    const s = document.querySelector(".cs-selection")!.getBoundingClientRect(),
      r = el.getBoundingClientRect();
    const off = Math.max(Math.abs(s.left - r.left), Math.abs(s.top - r.top));
    ok("selection box lands with the layer", off < 1.5, `off by ${off.toFixed(1)}px after the drop`);
  });

  await step("arrow nudges", async () => {
    const x = layer("Card").x;
    key(board, "ArrowRight", { shiftKey: true });
    await frame();
    ok("shift-arrow nudges 10", layer("Card").x === x + 10, `x ${x}→${layer("Card").x}`);
  });

  await step("handle resizes layer", async () => {
    const se = document.querySelector('.cs-handle[data-resize-handle="se"]');
    if (!se) throw Error(`no handle; selected ${selectedNames().join(", ")}`);
    w0 = parseFloat(layer("Card").style.width);
    await drag(se, center(se), 40, 0);
    w1 = parseFloat(layer("Card").style.width);
    ok("handle resizes layer", near(w1 - w0, 40 / zoom()), `width ${w0}→${w1}`);
    ok("resize leaves text content-sized", layer("Title").style.height === "fit-content", layer("Title").style.height);
  });

  await step("undo and redo", async () => {
    key(board, "z", { metaKey: true });
    await frame();
    ok("undo restores width", parseFloat(layer("Card").style.width) === w0, layer("Card").style.width);
    key(board, "z", { metaKey: true, shiftKey: true });
    await frame();
    ok("redo reapplies width", parseFloat(layer("Card").style.width) === w1, layer("Card").style.width);
  });

  await step("snapping", async () => {
    await click(row("Note"));
    const el = elOf("Note");
    const target = layer("Detail").y;
    // Aim 3 units short of Detail's top: inside the snap threshold at any zoom this demo fits to.
    const release = await hold(el, center(el), 0, (target - layer("Note").y + 3) * zoom());
    const guides = shown('.cs-guide[data-kind="snap"]').length;
    const s = document.querySelector(".cs-selection")!.getBoundingClientRect(),
      r = el.getBoundingClientRect();
    const follows = Math.abs(s.top - r.top) < 1.5 && Math.abs(s.left - r.left) < 1.5 && Math.abs(s.width - r.width) < 1.5;
    await release();
    ok("drag snaps to an edge", layer("Note").y === target, `y → ${layer("Note").y}, wanted ${target}`);
    ok("snap draws a guide", guides > 0, `${guides} guides mid-drag`);
    ok("selection box follows the drag", follows, `box ${s.top.toFixed(1)} vs layer ${r.top.toFixed(1)}`);
    ok("guides clear on drop", shown(".cs-guide").length === 0);
  });

  await step("alt measures", async () => {
    await click(row("Row 2"));
    key(window, "Alt");
    pointer(elOf("Home"), "pointerover", 0, 0);
    await frame();
    const labels = shown('.cs-guide[data-kind="measure"]').map((g) => g.dataset.label).join(",");
    const r = layer("Row 2");
    const want = [r.x, 390 - r.x - 342, r.y, 720 - r.y - 64].join(",");
    key(window, "Alt", {}, "keyup");
    await frame();
    ok("⌥ shows distances to the frame", labels === want, `${labels} (want ${want})`);
    ok("letting go of ⌥ hides them", shown('.cs-guide[data-kind="measure"]').length === 0);
  });

  await step("frame name", async () => {
    const names = () => [...document.querySelectorAll<HTMLElement>(".cs-frame-name > span")];
    const name = () => names().find((n) => n.textContent === "Detail")!;
    // Culled frames draw no name, so only those on the board count.
    const tops = doc().elements.filter((l) => l.page === layer("Detail").page && !l.parent && l.kind === "Frame" && !l.group && document.querySelector(`[data-layer="${l.id}"]`));
    ok("every top-level frame has a name", names().length === tops.length, `${names().length} names, ${tops.length} frames`);
    const at = () => {
      const n = name().getBoundingClientRect(),
        f = elOf("Detail").getBoundingClientRect();
      return Math.max(Math.abs(n.left - f.left), Math.abs(n.bottom - f.top));
    };
    ok("the name sits on the frame's top-left corner", at() < 1.5, `off by ${at().toFixed(1)}px`);
    const size = parseFloat(getComputedStyle(name()).fontSize) * zoom();
    ok("the name is 11px on screen at any zoom", near(size, 11), `${size.toFixed(2)}px at zoom ${zoom().toFixed(2)}`);
    const before = { ...layer("Detail") },
      z = zoom();
    await drag(name(), center(name()), 40, 24);
    ok("pressing the name selects the frame", selectedNames().join() === "Detail", selectedNames().join(", "));
    ok("the selected frame's name turns blue", name().parentElement!.hasAttribute("data-selected"));
    const moved = layer("Detail");
    ok("dragging the name moves the frame", near(moved.x - before.x, 40 / z) && near(moved.y - before.y, 24 / z), `x ${before.x}→${moved.x}, y ${before.y}→${moved.y}`);
    ok("the name moves with the frame", at() < 1.5, `off by ${at().toFixed(1)}px`);
    key(board, "z", { metaKey: true });
    await frame();
    ok("undo puts the frame back", layer("Detail").x === before.x && layer("Detail").y === before.y);
    api().agent.start({ name: "Claude", color: "#d97757" });
    api().agent.target(layer("Detail").id);
    await frame();
    const hidden = getComputedStyle(name().parentElement!).display === "none";
    api().agent.stop();
    await frame();
    ok("the agent's chip takes the name's place while it works on the frame", hidden && getComputedStyle(name().parentElement!).display !== "none");
  });

  await step("align", async () => {
    await click(row("Row 1"));
    button("Align right").click();
    await frame();
    ok("align right inside the frame", layer("Row 1").x === 390 - 342, `x → ${layer("Row 1").x}`);
    await click(row("Row 2"), { shiftKey: true });
    button("Align left").click();
    await frame();
    ok("align several to each other", layer("Row 1").x === layer("Row 2").x, `Row 1 ${layer("Row 1").x}, Row 2 ${layer("Row 2").x}`);
  });

  await step("flow", async () => {
    await click(row("Home"));
    button("Vertical").click();
    await frame();
    const home = layer("Home").style;
    ok("flow writes a vertical auto layout", home.display === "flex" && home.flexDirection === "column", `${home.display} ${home.flexDirection}`);
    const t = elOf("Title").getBoundingClientRect(),
      s = elOf("Subtitle").getBoundingClientRect();
    ok("children stack in order", t.bottom <= s.top + 0.5, `Title ends ${t.bottom.toFixed(0)}, Subtitle starts ${s.top.toFixed(0)}`);
    ok("section reads Auto layout", [...document.querySelectorAll(".cs-section h2")].some((h) => h.textContent === "Auto layout"));
    key(board, "z", { metaKey: true });
    await frame();
    ok("undo puts it back to freeform", layer("Home").style.display === "block", layer("Home").style.display);
  });

  await step("auto layout reorder", async () => {
    await click(row("Standard"));
    const el = elOf("Standard"),
      dark = elOf("Dark").getBoundingClientRect();
    const from = center(el);
    const release = await hold(el, from, dark.left + dark.width * 0.75 - from.x, 0);
    const insert = shown('.cs-guide[data-kind="insert"]').length;
    await release();
    const order = doc().elements.filter((l) => l.parent === layer("Icon variants").id).map((l) => l.name).join(",");
    ok("drag shows the insertion line", insert === 1, `${insert} lines`);
    ok("drop reorders the auto layout", order === "Dark,Standard,Development", order);
  });

  await step("lasso", async () => {
    const b = board.getBoundingClientRect();
    const box = { left: b.left + 4, top: b.top + 60, right: b.right - 4, bottom: b.bottom - 10 };
    // What the rectangle should touch: every page-level layer drawn inside it.
    const want = doc()
      .elements.filter((l) => !l.parent && l.page === "page-1")
      .filter((l) => {
        const r = elOf(l.name).getBoundingClientRect();
        return r.right > box.left && r.left < box.right && r.bottom > box.top && r.top < box.bottom;
      })
      .map((l) => l.name)
      .sort()
      .join(",");
    await drag(board, { x: box.left, y: box.top }, box.right - box.left, box.bottom - box.top);
    const names = selectedNames().sort().join(",");
    ok("lasso picks page-level layers", names === want, names || "nothing selected");
  });

  await step("tree keyboard reorder", async () => {
    const top = () => doc().elements.filter((l) => !l.parent && l.page === "page-1").map((l) => l.name).join(",");
    const order = top();
    const r = row("Note text") as HTMLElement;
    r.focus();
    for (const k of [" ", "ArrowUp", " "]) {
      key(r, k);
      await frame();
    }
    ok("tree keyboard reorder", top() !== order, `${order} → ${top()}`);
  });

  await step("duplicate and delete", async () => {
    const count = doc().elements.length;
    await click(row("Blob"));
    key(board, "d", { metaKey: true });
    await frame();
    ok("duplicate adds a layer", doc().elements.length === count + 1 && !!layer("Blob copy"), selectedNames().join(", "));
    key(board, "Backspace");
    await frame();
    ok("delete removes it", doc().elements.length === count);
  });

  await step("ctrl-wheel zooms", async () => {
    const b = board.getBoundingClientRect();
    const z0 = zoom();
    board.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: -200, ctrlKey: true, clientX: b.left + b.width / 2, clientY: b.top + b.height / 2 }));
    await frame();
    ok("ctrl-wheel zooms", zoom() > z0, `${z0.toFixed(2)} → ${zoom().toFixed(2)}`);
  });

  await step("selection follows zoom and pan", async () => {
    await click(row("Wordmark"));
    const b = board.getBoundingClientRect();
    board.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: -300, ctrlKey: true, clientX: b.left + 40, clientY: b.top + 40 }));
    await frame();
    board.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaX: 80, deltaY: 60, clientX: b.left + 40, clientY: b.top + 40 }));
    await frame();
    const s = document.querySelector(".cs-selection")!.getBoundingClientRect(),
      r = elOf("Wordmark").getBoundingClientRect();
    const off = Math.max(Math.abs(s.left - r.left), Math.abs(s.top - r.top), Math.abs(s.width - r.width), Math.abs(s.height - r.height));
    ok("selection box stays on the layer", off < 1.5, `off by ${off.toFixed(1)}px`);
  });

  await step("overlays hold still while the view moves", async () => {
    await click(row("Home"));
    const b = board.getBoundingClientRect();
    const box = () => {
      const s = document.querySelector(".cs-selection")!.getBoundingClientRect(),
        r = elOf("Home").getBoundingClientRect();
      return Math.max(Math.abs(s.left - r.left), Math.abs(s.top - r.top), Math.abs(s.width - r.width));
    };
    const name = () => {
      const n = [...document.querySelectorAll(".cs-frame-name > span")].find((e) => e.textContent === "Home")!.getBoundingClientRect(),
        r = elOf("Home").getBoundingClientRect();
      return Math.max(Math.abs(n.left - r.left), Math.abs(n.bottom - r.top));
    };
    const worst = { zoom: [0, 0], pan: [0, 0] };
    const read = (w: number[]) => {
      w[0] = Math.max(w[0], box());
      w[1] = Math.max(w[1], name());
    };
    // Read straight after each event, with no frame between: what the screen paints next.
    for (let i = 0; i < 12; i++) {
      board.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: i < 6 ? -40 : 40, ctrlKey: true, clientX: b.left + 200, clientY: b.top + 200 }));
      read(worst.zoom);
    }
    for (let i = 0; i < 12; i++) {
      board.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaX: 15, deltaY: -10, clientX: b.left + 200, clientY: b.top + 200 }));
      read(worst.pan);
    }
    await frame();
    const px = (n: number) => n.toFixed(1) + "px";
    ok("selection stays on the frame while zooming", worst.zoom[0] < 1.5, px(worst.zoom[0]));
    ok("frame name stays on the frame while zooming", worst.zoom[1] < 1.5, px(worst.zoom[1]));
    ok("selection stays on the frame while panning", worst.pan[0] < 1.5, px(worst.pan[0]));
    ok("frame name stays on the frame while panning", worst.pan[1] < 1.5, px(worst.pan[1]));
  });

  // The file behind the editor. These go through the app's own CanvasSession; only the
  // commands under it are faked.
  const until = async (test: () => boolean, ms = 4000) => {
    for (const end = Date.now() + ms; !test() && Date.now() < end; ) await new Promise((r) => setTimeout(r, 25));
    return test();
  };
  const onDisk = (name: string) => disk.read().elements.find((l) => l.name === name)!;
  const moved = (name: string, dx: number) => (d: Document): Document => ({ ...d, elements: d.elements.map((l) => (l.name === name ? { ...l, x: l.x + dx } : l)) });
  const notice = (label: string) => [...document.querySelectorAll<HTMLElement>(".cs-notice button")].find((b) => b.textContent === label);
  const off = (el: Element) => el.matches(":disabled, [aria-disabled='true']");

  await step("saving", async () => {
    await click(row("Hero"));
    const x = layer("Hero").x;
    key(board, "ArrowRight");
    await frame();
    const saved = await until(() => onDisk("Hero").x === x + 1);
    ok("an edit reaches the file", saved, `file x ${onDisk("Hero").x}, editor x ${layer("Hero").x}`);
  });

  await step("outside edit", async () => {
    const x = layer("Back").x;
    await disk.edit(moved("Back", 40), true);
    await frame();
    const left = parseFloat(getComputedStyle(elOf("Back")).left);
    ok("an outside edit shows on the board", layer("Back").x === x + 40 && left === x + 40, `document x ${layer("Back").x}, drawn at ${left}`);
    ok("the selection survives it", selectedNames().join() === "Hero", selectedNames().join(", "));
  });

  await step("editor regressions", async () => {
    const original = disk.read();
    const title = layer("Title").id;
    const homeName = [...document.querySelectorAll(".cs-frame-name > span")].find((n) => n.textContent === "Home")!;
    for (const [target, text] of [[elOf("Hero"), "Click another layer"], [board, "Click empty board"], [homeName, "Click a frame name"]] as const) {
      elOf("Title").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
      await frame();
      document.execCommand("insertText", false, text);
      await click(target);
      ok(text + " saves the inline draft", await until(() => onDisk("Title").text === text), onDisk("Title").text);
    }

    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="8" height="8"/></svg>';
    elOf("Title").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    await frame();
    const editor = elOf("Title").querySelector<HTMLElement>("[contenteditable]")!;
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", svg);
    const nativePaste = editor.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }));
    if (nativePaste) document.execCommand("insertText", false, svg);
    await click(board);
    ok("SVG pasted into text remains text", nativePaste && await until(() => onDisk("Title").text === svg)
      && doc().elements.length === original.elements.length);

    api().select([layer("Home").id]);
    await frame();
    const se = document.querySelector('.cs-handle[data-resize-handle="se"]')!;
    const childBox = () => {
      const { left, top, width, height } = getComputedStyle(elOf("Card"));
      return [left, top, width, height].join(" ");
    };
    const before = childBox();
    const release = await hold(se, center(se), 50, 25);
    ok("resizing a frame leaves its child's draft box alone", before === childBox(), before + " → " + childBox());
    await release();
    await flushCanvasDocument(file);

    api().select([title]);
    elOf("Title").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    pointer(elOf("Title"), "pointerover", 0, 0);
    await frame();
    await disk.edit(d => ({ ...d, elements: d.elements.map(l => l.id === title ? { ...l, page: "page-2", parent: null } : l) }), true);
    ok("moving a layer to another page clears its editor state", await until(() => {
      const state = api().view();
      const surface = document.querySelector(".cs-board")!;
      return state.page === "page-1" && !state.selected.length && !surface.querySelector("[contenteditable]") && !shown(".cs-hover").length;
    }));
    await disk.edit(() => original, true);
    await frame();
  });

  await step("culling and pending import", async () => {
    const original = disk.read();
    const far = Math.max(5000, window.innerWidth * 2);
    const outside = newLayer("Frame", "page-1", null, far, 40);
    outside.style.overflow = "visible";
    const inside = newLayer("Rectangle", outside.page, outside.id, 60 - far, 20);
    const clipped = newLayer("Frame", "page-1", null, far, 440);
    const clippedChild = newLayer("Rectangle", clipped.page, clipped.id, 0, 0);
    await disk.edit(d => ({ ...d, elements: [...d.elements, outside, inside, clipped, clippedChild] }), true);
    api().viewport.setViewport({ x: 0, y: 0, zoom: 1 });
    const node = (l: Layer) => document.querySelector<HTMLElement>(`[data-layer="${l.id}"]`);
    ok("overflow artwork draws even when its frame is off screen", await until(() => !!node(inside) &&
      Math.abs(node(inside)!.getBoundingClientRect().left - board.getBoundingClientRect().left - 60) < 1));
    ok("a wholly off-screen clipped frame is culled", !node(clipped));
    api().select([clippedChild.id]);
    ok("a selected descendant keeps its off-screen ancestor mounted", await until(() => !!node(clipped) && !!node(clippedChild)));

    const session = openCanvasDocument(file);
    const pending = newLayer("Text", "page-1", null, 0, 0);
    pending.text = "Pending import ".repeat(120_000);
    const stream = Blob.prototype.stream;
    let release = () => {};
    const gate = new Promise<void>(resolve => { release = resolve; });
    let held = false;
    // At this size the real import validator must read the compressed document.
    Blob.prototype.stream = function () {
      const source = stream.call(this);
      if (held || this.size < 1 << 20) return source;
      held = true;
      return source.pipeThrough(new TransformStream({ async transform(chunk, controller) {
        await gate;
        controller.enqueue(chunk);
      } }));
    };
    const importResult = session.importLayers("page-1", null, [pending]).then(() => "", String);
    try {
      if (!held) throw Error("The import did not wait for size validation.");
      await disk.draft(d => ({ ...d, pages: d.pages.map(p => ({ ...p, name: p.name + " preview" })) }));
      if (!await until(() => !!session.get().preview)) throw Error("The preview did not open.");
      release();
      const refusal = await importResult;
      ok("a preview that starts during import validation keeps both the lock and saved layers",
        refusal.includes("preview") && !!session.get().preview && !doc().elements.some(l => l.id === pending.id) &&
        !disk.read().elements.some(l => l.id === pending.id), refusal);
    } finally {
      Blob.prototype.stream = stream;
      release();
      await importResult;
      await disk.drop();
      await disk.edit(() => original, true);
      api().fit();
    }
  });

  await step("conflict", async () => {
    await disk.edit(moved("Back", 5), false);
    const lost = onDisk("Back").x;
    let x = layer("Hero").x;
    key(board, "ArrowRight");
    await frame();
    ok("a save over a changed file asks", await until(() => !!notice("Keep my edits") && !!notice("Reload from disk")));
    notice("Keep my edits")?.click();
    const kept = await until(() => onDisk("Hero").x === x + 1 && !notice("Keep my edits"));
    ok("keeping my edits writes them over the file", kept && onDisk("Back").x !== lost, `file Hero x ${onDisk("Hero").x}, Back x ${onDisk("Back").x}`);

    await disk.edit(moved("Back", 7), false);
    const theirs = onDisk("Back").x;
    x = layer("Hero").x;
    key(board, "ArrowRight");
    await frame();
    await until(() => !!notice("Reload from disk"));
    const confirm = window.confirm;
    window.confirm = () => true;
    notice("Reload from disk")?.click();
    window.confirm = confirm;
    const reloaded = await until(() => layer("Back").x === theirs && !notice("Reload from disk"));
    ok("reloading takes the file's version", reloaded && layer("Hero").x === x, `Back x ${layer("Back").x}, Hero x ${layer("Hero").x}`);
  });

  await step("reopen", async () => {
    await click(row("Hero"));
    button("Align left").click();
    await frame();
    ok("undo has a step after an edit", !off(button("Undo")));
    await until(() => onDisk("Hero").x === layer("Hero").x);
    const before = doc(),
      x = layer("Hero").x;
    await reopen();
    await until(() => !!document.querySelector(".cs-board"));
    await frame();
    ok("reopening reads the file again", doc() !== before && layer("Hero").x === x && x === 0, `Hero x ${layer("Hero").x}`);
    ok("a fresh file has nothing to undo", off(button("Undo")));
  });

  // Styled text (CBN-273). The demo's Card label carries one run, over "2:30 pm".
  await step("rich text", async () => {
    const label = () => layer("Card label");
    const styled = () => {
      const l = label();
      return (l.runs ?? []).map((r) => l.text.slice(r.start, r.end)).join("|");
    };
    const box = () => elOf("Card label").querySelector<HTMLElement>(".cs-text")!;
    const span = [...box().querySelectorAll<HTMLElement>("span")].find((s) => s.textContent === "2:30 pm");
    ok("the board draws a styled run", span?.textContent === "2:30 pm" && getComputedStyle(span).color === "rgb(90, 31, 6)", span ? `${span.textContent} in ${getComputedStyle(span).color}` : "no span");

    let typedHtml = "";
    // Edits the label in place: places the selection by text offsets, types, then leaves the box.
    const type = async (pick: (text: string) => [number, number], insert: string, then?: () => void) => {
      elOf("Card label").dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
      await frame();
      const el = box();
      const [start, end] = pick(label().text);
      const at = (offset: number): [Node, number] => {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          const length = (n as Text).data.length;
          if (offset <= length) return [n, offset];
          offset -= length;
        }
        return [el, el.childNodes.length];
      };
      const range = document.createRange();
      range.setStart(...at(start));
      range.setEnd(...at(end));
      getSelection()!.removeAllRanges();
      getSelection()!.addRange(range);
      document.execCommand("insertText", false, insert);
      then?.();
      typedHtml = el.innerHTML;
      el.blur();
      await frame();
    };
    await type(() => [0, 0], "New ");
    ok("typing before a run moves it", styled() === "2:30 pm", `${JSON.stringify(label().text)} styles ${JSON.stringify(styled())}`);
    await type((t) => [t.indexOf("2:3") + 3, t.indexOf("2:3") + 3], "X");
    ok("typing inside a run grows it", styled() === "2:3X0 pm", `styles ${JSON.stringify(styled())}`);
    await type((t) => [t.indexOf("review"), t.indexOf("review") + 6], "notes");
    ok("replacing text before a run keeps it on its words", label().text === "New Design notes\n2:3X0 pm" && styled() === "2:3X0 pm", `${JSON.stringify(label().text)} styles ${JSON.stringify(styled())}`);
    // A box hides a trailing newline, so browsers pad the last empty line with a filler: a doubled
    // newline or a `<br>`. Neither is text. The box HTML rides in the detail for when this breaks.
    await type((t) => [t.length, t.length], "\n");
    ok("a line break at the end adds one line", label().text === "New Design notes\n2:3X0 pm\n", JSON.stringify(label().text) + " from " + JSON.stringify(typedHtml));
    await type((t) => [t.length, t.length], "\n", () => document.execCommand("delete"));
    ok("Enter then Backspace at the end leaves the text as it was", label().text === "New Design notes\n2:3X0 pm\n", JSON.stringify(label().text) + " from " + JSON.stringify(typedHtml));
    await type((t) => [t.length, t.length], "Room 4");
    ok("typing on a new line leaves the run where it was", label().text === "New Design notes\n2:3X0 pm\nRoom 4" && styled() === "2:3X0 pm", `${JSON.stringify(label().text)} styles ${JSON.stringify(styled())}`);

    // A range picked in the Typography box styles that range alone.
    await click(row("Card label"));
    const text = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Text content"]')!;
    text.focus();
    text.setSelectionRange(0, 3);
    // React reads a text box's selection on the key or pointer release that made it, not on the call.
    key(text, "Shift", { shiftKey: true }, "keyup");
    await until(() => !!document.querySelector('input[aria-label="Selection color"]'), 2000);
    const color = document.querySelector<HTMLInputElement>('input[aria-label="Selection color"]');
    if (color) {
      color.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(color, "#2393f1");
      color.dispatchEvent(new Event("input", { bubbles: true }));
      color.blur();
      await frame();
    }
    ok("a selection in the text box styles that range alone", !!color && styled() === "New|2:3X0 pm" && !label().style.color, color ? `styles ${JSON.stringify(styled())}` : "no Selection color field");
    const runs = JSON.stringify(label().runs);
    ok("styled runs reach the file", await until(() => JSON.stringify(disk.read().elements.find((l) => l.name === "Card label")?.runs) === runs), runs);
    await reopen();
    await frame();
    const drawn = [...elOf("Card label").querySelectorAll<HTMLElement>(".cs-text span[style]")].map((span) => span.style.color).filter(Boolean);
    ok("styled runs draw on the board after reopen", drawn.length > 0 && JSON.stringify(layer("Card label").runs) === runs, drawn.join(", ") || "no styled span");
  });

  // `carbon canvas view …`, through the same entry the app's dispatcher calls.
  const view = (args: ViewAction) =>
    canvasWindowPart("editor", { project: file.project, folder: file.folder, canvas: file.name, command: { group: "view", args } }) as Promise<Record<string, unknown> | undefined>;
  const refused = async (args: ViewAction) => {
    try {
      await view(args);
      return "";
    } catch (e) {
      return String(e);
    }
  };
  await step("view commands", async () => {
    const state = async () => (await view({ op: "state" }))!;
    const first = await state();
    ok("view state describes the editor", first.ready === true && first.page === "page-1" && first.tool === "Select" && Array.isArray(first.boardSize), JSON.stringify({ page: first.page, tool: first.tool, layers: first.layers }));

    await view({ op: "select", id: layer("Card").id });
    await frame();
    ok("view select picks the layer", selectedNames().join() === "Card" && (await state()).layer === layer("Card").id, selectedNames().join(", "));
    await view({ op: "tool", tool: "Hand" });
    await frame();
    const hand = document.querySelector(".cs-board")!.getAttribute("data-tool");
    await view({ op: "tool", tool: "Select" });
    ok("view tool switches tools", hand === "hand" && (await state()).tool === "Select", String(hand));
    await view({ op: "zoom", factor: 2 });
    const zoomed = ((await state()).view as { zoom: number }).zoom;
    await view({ op: "fit" });
    const fitted = ((await state()).view as { zoom: number }).zoom;
    ok("view zoom and fit move the view", zoomed === 2 && fitted > 0 && fitted <= 1, `zoom ${zoomed} → ${fitted}`);
    await view({ op: "page", id: "page-2" });
    await frame();
    const paged = (await state()).page;
    await view({ op: "page", id: "page-1" });
    await frame();
    ok("view page changes page", paged === "page-2" && !!row("Home"), String(paged));
    const pen = await refused({ op: "tool", tool: "Pen" });
    ok("view tool takes the vector tools", !pen && api().view().tool === "Pen", pen);
    await view({ op: "tool", tool: "Select" });
    const fold = await refused({ op: "tree", id: layer("Card").id, visibility: "hide" });
    ok("what is not rebuilt is refused in words", fold.endsWith("is not in the new canvas editor yet."), fold);
    ok("an unknown layer is refused", (await refused({ op: "select", id: "nope" })).includes("Unknown layer"));

    await view({ op: "select", id: layer("Hero").id });
    const x = layer("Hero").x;
    key(document.querySelector(".cs-board")!, "ArrowRight");
    await view({ op: "save" });
    const saved = onDisk("Hero").x === x + 1;
    await view({ op: "undo" });
    const undone = onDisk("Hero").x === x;
    await view({ op: "redo" });
    ok("view save, undo and redo write session history to disk", saved && undone && onDisk("Hero").x === x + 1);
    await disk.edit(moved("Hero", 20), false);
    key(document.querySelector(".cs-board")!, "ArrowRight");
    const conflict = await refused({ op: "save" });
    await view({ op: "keep-mine" });
    ok("view keep-mine resolves a conflicting save", conflict.includes("Canvas changed on disk") && onDisk("Hero").x === x + 2);
    await disk.edit(moved("Hero", 7), false);
    await view({ op: "reload" });
    ok("view reload reads the latest file", layer("Hero").x === x + 9);
  });

  // `export-jsx`, `layer html --replace` and `view selection`, on the modules the server runs, in a real browser.
  await step("code round trip", async () => {
    await view({ op: "select", id: layer("Home").id });
    const picked = (await view({ op: "selection" })) as { page: string; layers: { id: string; name: string; kind: string; parent: string | null }[] };
    ok("view selection names the selected layers", picked.page === "page-1" && picked.layers.length === 1 &&
      picked.layers[0].name === "Home" && picked.layers[0].kind === "Frame" && picked.layers[0].parent === null, JSON.stringify(picked));

    const saved = disk.read();
    const home = saved.elements.find((l) => l.name === "Home")!;
    const { jsx } = exportCode(saved, home, {});
    const subtree = (d: Document) => {
      const ids = new Set([home.id]);
      for (let size = 0; size !== ids.size; ) {
        size = ids.size;
        for (const l of d.elements) if (l.parent && ids.has(l.parent)) ids.add(l.id);
      }
      return d.elements.filter((l) => ids.has(l.id));
    };
    const canonical = (value: unknown): string => JSON.stringify(value, (_, v) =>
      v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b))) : v) ?? "undefined";
    const differences = (before: Layer[], after: Document) => {
      const byId = new Map(after.elements.map((l) => [l.id, l]));
      return before.flatMap((l) => {
        const next = byId.get(l.id);
        if (!next) return [l.name + " lost its id"];
        const flat = (x: Layer) => {
          const { style, ...rest } = x;
          return { ...rest, ...Object.fromEntries(Object.entries(style).map(([k, v]) => ["style." + k, v])) } as Record<string, unknown>;
        };
        const a = flat(l), b = flat(next);
        return [...new Set([...Object.keys(a), ...Object.keys(b)])]
          .filter((k) => canonical(a[k]) !== canonical(b[k]))
          .map((k) => `${l.name}.${k}: ${canonical(a[k]).slice(0, 80)} → ${canonical(b[k]).slice(0, 80)}`);
      });
    };
    const same = structuredClone(saved);
    importHtml(same, { markup: jsx, replace: home.id });
    const unchanged = differences(subtree(saved), same);
    ok("export-jsx written back with --replace changes nothing", unchanged.length === 0 && subtree(same).map((l) => l.id).join() === subtree(saved).map((l) => l.id).join(), unchanged.slice(0, 4).join("; "));
    ok("the replaced group keeps its place among its siblings", same.elements.indexOf(same.elements.find((l) => l.id === home.id)!) === saved.elements.indexOf(home));
    // Hugging and auto-layout frames, vectors in a flow and loose layers, each written back over itself.
    const others = saved.elements.filter((l) => !l.parent && l !== home).flatMap((root) => {
      const copy = structuredClone(saved);
      try {
        importHtml(copy, { markup: exportCode(saved, root, {}).jsx, replace: root.id });
      } catch (e) {
        return [root.name + ": " + String(e)];
      }
      const ids = new Set([root.id]);
      for (const l of saved.elements) if (l.parent && ids.has(l.parent)) ids.add(l.id);
      return differences(saved.elements.filter((l) => ids.has(l.id)), copy);
    });
    ok("every top-level layer in the demo round-trips", others.length === 0, others.slice(0, 4).join("; "));

    const responsive = newLayer("Frame", home.page, home.id, 12, 15);
    Object.assign(responsive.style, { width: "50%", height: "auto" });
    const react = newLayer("React", home.page, responsive.id, 0, 0);
    react.code = 'export default function Message() { return <div><p>Hello</p></div>; }';
    react.css = "p { color: red }";
    react.style.height = "fit-content";
    const paint = newLayer("Rectangle", home.page, responsive.id, 0, 48);
    const shadow = newEffect("Shadow");
    shadow.enabled = false;
    paint.effects.unshift(shadow);
    const gradient = paint.effects[1];
    Object.assign(gradient.fields, { type: "Radial", color: "@brand", opacity: "@fade", end: "#fafafa", angle: "75deg" });
    gradient.stops = [{ id: "mid", color: "@named-color", at: "40%" }];
    paint.style.borderRadius = "@named-radius";
    const fixtures: Document = { ...saved, elements: [...saved.elements, responsive, react, paint], tokens: [
      { id: "brand", name: "Brand primary", kind: "Color", value: "#123456" },
      { id: "fade", name: "Shared token", kind: "Opacity", value: "40%" },
      { id: "named-color", name: "Shared token", kind: "Color", value: "#dd5544" },
      { id: "named-radius", name: "Shared token", kind: "Radius", value: "6px" },
    ] };
    const roundTrip = (root: Layer) => {
      const exported = exportCode(fixtures, root, {});
      const copy = structuredClone(fixtures);
      importHtml(copy, { markup: exported.jsx, replace: root.id });
      return { copy, ...exported };
    };
    const nested = roundTrip(responsive);
    const rootReact = roundTrip(react);
    const reactDiff = [...differences([react], nested.copy), ...differences([react], rootReact.copy)];
    ok("React source, CSS and layer survive nested and root exports", !reactDiff.length &&
      nested.files["CanvasLayer1.tsx"] === react.code && rootReact.files["CanvasLayer0.tsx"] === react.code &&
      rootReact.files["CanvasLayer0.css"] === react.css, reactDiff.join("; "));
    const responsiveDiff = differences([responsive], nested.copy);
    ok("authored percentage and auto sizes survive a selected child export", !responsiveDiff.length, responsiveDiff.join("; "));
    const paintDiff = differences([paint], nested.copy);
    ok("token-bound paint, opacity and radius round-trip with all effect and stop IDs", !paintDiff.length, paintDiff.join("; "));
    const painted = structuredClone(fixtures);
    importHtml(painted, { markup: nested.jsx.replace(' 40%,', ' 45%,'), replace: responsive.id });
    const changedGradient = painted.elements.find(l => l.id === paint.id)?.effects[1];
    ok("editing a gradient stop in CSS keeps its id and the hidden effect fields", changedGradient?.id === gradient.id &&
      changedGradient.fields.angle === "75deg" && changedGradient.stops?.[0].id === "mid" && changedGradient.stops[0].at === "45%");

    const edited = jsx.replace('{"Good morning"}', '{"Good evening"}').replace('"background":"#ff7a45"', '"background":"linear-gradient(90deg, #ff7a45, #2f6bff)"');
    const next = structuredClone(saved);
    importHtml(next, { markup: edited, replace: home.id });
    const changed = differences(subtree(saved), next);
    const fill = next.elements.find((l) => l.name === "Card")!.effects[0];
    ok("an edit to the code changes that and nothing else", changed.length === 2 && changed.every((d) => d.startsWith("Title.text") || d.startsWith("Card.effects")) &&
      fill.fields.type === "Linear" && fill.fields.end === "#2f6bff", changed.join("; "));
    await disk.edit(() => next, true);
    ok("the edited code draws on the board", await until(() => elOf("Title").textContent === "Good evening"));

    const added = structuredClone(disk.read());
    const ids = importHtml(added, { page: "page-1", parent: home.id, markup: '<div style={{display: "flex", gap: 8}}>\n  <span style={{color: "#123456"}}>{"Inbox"}</span>\n</div>' });
    const [row, text] = ids.map((id: string) => added.elements.find((l) => l.id === id)!);
    ok("layer html takes new JSX", ids.length === 2 && row.style.gap === "8px" && row.style.flexDirection === "row" && text.text === "Inbox" && text.effects[0].fields.color === "#123456",
      canonical({ gap: row.style.gap, text: text.text }));
    let refusal = "";
    try {
      importHtml(structuredClone(saved), { markup: "<div>{items.map(i => i)}</div>", replace: home.id });
    } catch (e) {
      refusal = String(e);
    }
    ok("JSX that would need running is refused", refusal.includes("literal"), refusal);

    // A kept vector resized in code scales its path to match, as `layer style` does.
    const vector = saved.elements.find((l) => l.kind === "Vector" && l.path);
    if (vector?.path) {
      const resized = structuredClone(saved);
      const wider = vector.path.width * 2;
      const code = exportCode(saved, vector, {}).jsx.replace(/"width":"[\d.]+px"/, `"width":"${wider}px"`);
      importHtml(resized, { markup: code, replace: vector.id });
      const after = resized.elements.find((l) => l.id === vector.id)!;
      ok("a vector resized in code scales its path", after.path?.width === wider && after.style.width === wider + "px" && after.path.d !== vector.path.d,
        canonical({ width: after.style.width, path: after.path?.width }));
    } else ok("a vector resized in code scales its path", false, "no vector in the demo");

    // Hand-written markup with no id on its root keeps the replaced layer's id, and only that.
    const fresh = structuredClone(saved);
    const [rootId, ...rest] = importHtml(fresh, { markup: '<div style="display:flex;gap:4px"><span>New</span></div>', replace: home.id });
    const root = fresh.elements.find((l) => l.id === rootId)!;
    const kids = fresh.elements.filter((l) => l.parent === home.id);
    ok("a root with no id keeps the replaced layer's id alone", rootId === home.id && root.name !== "Home" && kids.length === 1 && kids[0].id === rest[0] &&
      !subtree(saved).some((l) => l !== home && fresh.elements.some((f) => f.id === l.id)),
      canonical({ rootId, name: root.name, kids: kids.length }));
    const card = saved.elements.find((l) => l.name === "Card")!;
    const drawn = structuredClone(saved);
    const [svgId, ...parts] = importHtml(drawn, { markup: '<svg width="20" height="20" viewBox="0 0 20 20"><path d="M0 0L20 20" stroke="red"/></svg>', replace: card.id });
    // An imported svg is a frame of vectors, so its parts must follow the frame onto the kept id.
    const orphans = drawn.elements.filter((l) => l.parent && !drawn.elements.some((p) => p.id === l.parent));
    const under = parts.filter((id) => drawn.elements.find((l) => l.id === id)?.parent === card.id);
    ok("an svg root with no id keeps it too, with its parts under it", svgId === card.id && under.length > 0 && orphans.length === 0,
      canonical({ svgId, card: card.id, under: under.length, orphans: orphans.length }));

    // An agent command saves the reader's last edit at once, before the editor's own debounce would.
    await view({ op: "select", id: layer("Hero").id });
    const x = onDisk("Hero").x;
    key(document.querySelector(".cs-board")!, "ArrowRight");
    const receipt = await flushCanvasDocument(file);
    ok("an agent command saves the editor's pending edit first", receipt.status === "saved" && onDisk("Hero").x === x + 1, `${x} → ${onDisk("Hero").x}`);
    ok("a clean editor confirms the current revision", (await flushCanvasDocument(file)).status === "clean");
    await disk.edit(moved("Hero", 20), false);
    key(document.querySelector(".cs-board")!, "ArrowRight");
    const rejected = await flushCanvasDocument(file).then(() => "", String);
    ok("agent flush refuses a save conflict", rejected.includes("conflict") && onDisk("Hero").x === x + 21, rejected);
    await view({ op: "reload" });
  });

  // Last, since it leaves the board on the Poster page. An agent's preview, on the real session path.
  await step("agent preview", async () => {
    let finished = false;
    const saves = disk.saves();
    const known = new Set(doc().elements.map((l) => l.id));
    const firstAppearance = new Map<string, boolean>();
    const board = document.querySelector(".cs-board")!;
    const observer = new MutationObserver(() => {
      for (const el of board.querySelectorAll<HTMLElement>(".cs-layer")) {
        const id = el.dataset.layer!;
        if (known.has(id) || firstAppearance.has(id)) continue;
        const body = el.querySelector(":scope > .cs-text, :scope > .cs-vector, :scope > .cs-video, :scope > .cs-placeholder");
        firstAppearance.set(id, el.hasAttribute("data-building") && (!body || getComputedStyle(body).visibility === "hidden"));
      }
    });
    observer.observe(board, { childList: true, subtree: true });
    const run = agentBuildsPoster(api(), disk, { pause: 160 }).finally(() => (finished = true));
    // Sample the whole run: one moment can land between drafts, a run of them cannot.
    let skeletons = 0,
      withCursor = 0,
      boxed = 0;
    let name = "", note = "";
    while (!finished) {
      await new Promise((r) => setTimeout(r, 25));
      skeletons = Math.max(skeletons, document.querySelectorAll(".cs-layer[data-building]").length);
      if (shown(".cs-agent-cursor").length) {
        withCursor++;
        name ||= document.querySelector<HTMLElement>(".cs-agent-cursor")?.dataset.name ?? "";
        const box = document.querySelector<HTMLElement>(".cs-agent-selection");
        if (box && box.style.display !== "none") boxed++;
      }
      // The name arrives with the session lookup, so the notice is read once it has settled.
      note = document.querySelector("[data-testid=canvas-agent-notice]")?.textContent || note;
    }
    await run;
    observer.disconnect();
    const expected = posterLayers("page-poster").length;
    ok("each new poster layer first appears as a skeleton", firstAppearance.size === expected && [...firstAppearance.values()].every(Boolean),
      `${[...firstAppearance.values()].filter(Boolean).length} of ${expected} layers`);
    await new Promise((r) => setTimeout(r, 700));
    ok("a draft's layers arrive as skeletons", skeletons > 0, `up to ${skeletons} at once`);
    ok("the agent's cursor carries its name", name === "Claude", name || "no cursor seen");
    // The cursor is up a beat before its first visit, and between drafts it rests where it was.
    ok("its selection holds while it works", withCursor > 0 && boxed / withCursor > 0.8, `${boxed} of ${withCursor} samples`);
    ok("a notice says who is editing", note.startsWith("Claude is editing"), note);
    ok("the preview ends clean", !document.querySelector(".cs-layer[data-building]") && !shown(".cs-agent-cursor").length && !document.querySelector("[data-testid=canvas-agent-notice]"));
    const built = (d: Document) => d.elements.filter((l) => l.page === "page-poster").length;
    ok("saving the preview writes the file", built(disk.read()) === expected && built(doc()) === expected, `${built(disk.read())} layers on disk`);
    ok("the preview did not go through the editor's save", disk.saves() === saves, `${disk.saves() - saves} editor saves`);

    const posterLayer = (d: Document, name: string) => d.elements.find((l) => l.page === "page-poster" && l.name === name)!;
    const title = posterLayer(doc(), "Title");
    await openAll();
    await click(row("Title"));
    key(board, "ArrowRight");
    ok("the board takes edits again after save", await until(() => posterLayer(disk.read(), "Title").x === title.x + 1));

    const subtitle = posterLayer(doc(), "Subtitle");
    await view({ op: "tool", tool: "Text" });
    await disk.draft((d) => ({ ...d, elements: d.elements.filter((l) => l.id !== subtitle.id) }));
    if (!await until(() => !!document.querySelector("[data-testid=canvas-agent-notice]") && !row("Subtitle")))
      throw Error("The subtitle preview did not open.");
    await click(row("Title"));
    const picked = api().view().selected.includes(title.id);
    key(board, "Backspace");
    key(board, "f");
    const undo = await refused({ op: "undo" });
    const text = await refused({ op: "tool", tool: "Text" });
    const toolsOff = off(button("Frame")) && !off(button("Hand")) && api().view().tool === "select";
    ok("the board selects and refuses edits during a preview",
      picked && api().view().doc.elements.some((l) => l.id === title.id) && toolsOff && undo.includes("locked") && text.includes("locked"));

    await view({ op: "pan", x: 17, y: 29 });
    const pan = api().view().viewport;
    await view({ op: "zoom", factor: 0.75 });
    ok("pan and zoom work during a preview", pan.x === 17 && pan.y === 29 && api().view().viewport.zoom === 0.75);
    const marker = newLayer("Rectangle", "page-poster", null, 30, 30);
    const addMarker = (d: Document) => ({ ...d, elements: [...d.elements.filter((l) => l.id !== subtitle.id), marker] });
    await disk.draft(addMarker);
    const markerOnBoard = () => board.querySelector(`[data-layer="${marker.id}"]`);
    const revealed = await until(() => !!markerOnBoard() && !markerOnBoard()!.hasAttribute("data-building") && shown(".cs-agent-cursor").length > 0);
    await view({ op: "page", id: "page-2" });
    await frame();
    ok("switching pages hides the other page's cursor and selection", revealed && !shown(".cs-agent-cursor").length && !shown(".cs-agent-selection").length);
    await view({ op: "page", id: "page-poster" });
    await frame();
    await disk.draft(addMarker, "demo-codex");
    ok("a new owner starts its own preview even when the draft content matches", await until(() =>
      markerOnBoard()?.hasAttribute("data-building") === true && document.querySelector("[data-testid=canvas-agent-notice]")?.textContent?.startsWith("Codex is editing") === true));
    await disk.drop();
    await frame();
    ok("a dropped preview restores the saved layer", !!row("Subtitle") && !document.querySelector("[data-testid=canvas-agent-notice]"));
    await view({ op: "undo" });
    ok("the board takes edits again after cancel", posterLayer(disk.read(), "Title").x === title.x);
  });
  await step("Ask and comments", async () => {
    await view({ op: "page", id: "page-2" });
    await frame();
    await view({ op: "zoom", factor: 1.25 });
    await view({ op: "pan", x: 16, y: 22 });
    await frame();
    const board = document.querySelector<HTMLElement>(".cs-board")!;
    const pin = () => board.querySelector<HTMLButtonElement>(".ce-comment-pin");
    const findButton = (text: string) => [...board.querySelectorAll("button")].find(b => b.textContent === text)!;
    const origin = board.getBoundingClientRect();
    const savedPin = () => disk.read().pages.find(p => p.id === "page-2")!.comments![0];
    const savedCount = savedPin().replies?.length ?? 0;
    const at = pin()!.getBoundingClientRect();
    ok("saved pin follows the viewport", Math.abs(at.left - origin.left - (16 + 65 * 1.25)) < 1 &&
      Math.abs(at.bottom - origin.top - (22 + 65 * 1.25)) < 1);
    pin()!.click();
    await frame();
    const reply = board.querySelector<HTMLInputElement>('[aria-label="Reply to thread"]')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(reply, "Keep this corner.");
    reply.dispatchEvent(new Event("input", { bubbles: true }));
    await frame();
    findButton("Reply").click();
    await view({ op: "save" });
    ok("thread reply is saved through the session", savedPin().replies?.length === savedCount + 1 &&
      savedPin().replies?.at(-1)?.text === "Keep this corner.");
    findButton("Resolve").click();
    await frame();
    ok("resolving hides the saved pin", !pin());
    findButton("Show resolved").click();
    await frame();
    if (!board.querySelector(".ce-comment-box")) {
      pin()!.click();
      await frame();
    }
    findButton("Reopen").click();
    await view({ op: "save" });
    ok("resolved threads can be shown and reopened", savedPin().status === "open");
    findButton("Send thread to chat").click();
    ok("the thread can be sent from its pin", await until(() => !!document.querySelector("[data-testid=sent-thread]")));
    await canvasWindowPart("markup", { ...file, canvas: file.name, command: { group: "comment", args: { op: "send", id: "scratch-note" } } });
    ok("comment send carries the thread and its picture", await until(() => document.querySelector("[data-testid=sent-thread]")?.textContent?.includes("Keep this corner.") === true));
    const sampleThread = async () => {
      const image = new Image();
      image.src = "data:image/png;base64," + disk.threadCrop();
      await image.decode();
      const ctx = document.createElement("canvas").getContext("2d")!;
      ctx.canvas.width = image.width;
      ctx.canvas.height = image.height;
      ctx.drawImage(image, 0, 0);
      return [...ctx.getImageData(Math.floor(image.width / 2) + 12, Math.floor(image.height / 2), 1, 1).data].join(",");
    };
    const visiblePixel = await sampleThread();
    const panDistance = Math.max(5000, board.clientWidth * 2);
    await view({ op: "pan", x: 16 + panDistance, y: 22 + panDistance });
    const culled = await until(() => !board.querySelector(`[data-layer="${layer("Lonely box").id}"]`));
    await canvasWindowPart("markup", { ...file, canvas: file.name, command: { group: "comment", args: { op: "send", id: "scratch-note" } } });
    const offscreenPixel = await sampleThread();
    ok("a saved comment's crop includes artwork after it leaves the viewport", culled &&
      visiblePixel === "47,107,255,255" && offscreenPixel === visiblePixel, visiblePixel + " → " + offscreenPixel);
    await view({ op: "pan", x: 16, y: 22 });
    await disk.draft(d => ({ ...d, pages: d.pages.map(p => p.id === "page-2" ? { ...p, name: "Scratch preview" } : p) }));
    await until(() => !!document.querySelector("[data-testid=canvas-agent-notice]"));
    ok("an agent preview locks replies and resolving", !!board.querySelector("input[aria-label='Reply to thread']:disabled") &&
      !!board.querySelector(".ce-thread-status:disabled") && off(button("Ask")));
    const lockedAnnotation = await Promise.resolve().then(() => canvasWindowPart("ask", { ...file, canvas: file.name,
      command: { group: "view", args: { op: "annotate", x: 0, y: 0, width: 10, height: 10, note: "Locked" } } })).then(() => "", String);
    ok("view annotate respects the preview lock", lockedAnnotation.includes("locked") && !readAnnotations("demo-canvas").length);
    await disk.drop();
    await frame();
    pin()!.click();
    await frame();

    clearAnnotations("demo-canvas");
    key(board, "c");
    await frame();
    const overlay = board.querySelector("carbon-annotate")!.shadowRoot!;
    const r = board.getBoundingClientRect();
    const pick = { x: r.left + 130, y: r.top + 140 };
    await drag(board, pick, 30, 20);
    const note = overlay.querySelector("textarea")!;
    note.value = "Check this region";
    note.dispatchEvent(new Event("input"));
    overlay.querySelector<HTMLButtonElement>('[aria-label="Save comment"]')!.click();
    const refresh = [...document.querySelectorAll("button")].find(b => b.textContent === "Hold ⌥")!;
    refresh.click();
    await frame();
    refresh.click();
    await frame();
    ok("Ask retains its batch when the host refreshes the same file", board.querySelector("carbon-annotate")?.shadowRoot === overlay &&
      overlay.querySelector(".marker")?.textContent === "1");
    for (const type of ["mousedown", "mouseup"]) pointer(board, type, pick.x, pick.y);
    note.value = "Check this layer";
    note.dispatchEvent(new Event("input"));
    overlay.querySelector<HTMLButtonElement>('[aria-label="Send annotations to the chat"]')!.click();
    await until(() => readAnnotations("demo-canvas").length === 2 && readAnnotations("demo-canvas").every(a => !a.preparing));
    const [region, element] = readAnnotations("demo-canvas");
    ok("Ask adds a region and a layer to the draft in order", region?.note === "Check this region" && region.target.kind === "region" &&
      element?.target.kind === "element" && element.target.selector === layer("Lonely box").id && element.note === "Check this layer" && api().view().tool === "select");
    ok("the region uses page coordinates at the current zoom", !!region && Math.abs(region.rect.x - (130 - 16) / 1.25) < 1 &&
      Math.abs(region.rect.y - (140 - 22) / 1.25) < 1 && region.rect.width === 24 && region.rect.height === 16);
    const image = new Image();
    image.src = region?.crop?.preview ?? "";
    await image.decode();
    const sample = document.createElement("canvas").getContext("2d")!;
    sample.drawImage(image, 0, 0);
    const pixel = [...sample.getImageData(15, 10, 1, 1).data].join(",");
    ok("the region screenshot contains the selected pixels", image.width === 30 && image.height === 20 &&
      pixel === "47,107,255,255", pixel);
    ok("Ask leaves the saved pin in the file", disk.read().pages.find(p => p.id === "page-2")!.comments?.length === 1 && !!element?.crop?.path);

    const switchTab = [...document.querySelectorAll("button")].find(b => b.textContent === "Session tab")!;
    switchTab.click();
    await frame();
    try {
      await canvasWindowPart("ask", { ...file, canvas: file.name, command: { group: "view",
        args: { op: "annotate", x: 10, y: 10, width: 20, height: 20, note: "Session only" } } }, true);
      ok("view annotate goes to the session tab's composer", readAnnotations("demo-session")[0]?.note === "Session only" &&
        !!readAnnotations("demo-session")[0]?.crop && readAnnotations("demo-canvas").length === 2);
    } finally {
      clearAnnotations("demo-canvas");
      clearAnnotations("demo-session");
      switchTab.click();
    }
  });
  await step("paint and theme", async () => {
    const labeled = <T extends HTMLElement>(name: string, root: ParentNode = document) => {
      const el = root.querySelector<T>(`[aria-label="${name}"]`);
      if (!el) throw Error("Missing control: " + name);
      return el;
    };
    const byText = (selector: string, text: string) => {
      const el = [...document.querySelectorAll<HTMLElement>(selector)].find(el => el.textContent?.trim() === text);
      if (!el) throw Error("Missing " + selector + ": " + text);
      return el;
    };
    const menu = async (trigger: HTMLElement, choice: string) => {
      await click(trigger);
      byText('[role="menuitem"]', choice).click();
      await frame();
    };
    const selectOption = async (trigger: HTMLElement, choice: string) => {
      trigger.focus();
      key(trigger, "Enter");
      await frame();
      const option = byText('[role="listbox"] [role="option"]', choice);
      option.focus();
      key(option, "Enter");
      await frame();
    };
    const typeField = async (input: HTMLInputElement, text: string) => {
      input.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await frame();
      return input;
    };
    const theme = (args: ViewAction) => canvasWindowPart("theme", { ...file, canvas: file.name, command: { group: "view", args } });
    const closePaint = async () => { labeled("Close", document.querySelector(".cia-pop")!).click(); await frame(); };
    await frame();
    await view({ op: "mode", mode: "Theme" });
    ok("view mode opens Theme", (await view({ op: "state" }))?.mode === "Theme" && !!document.querySelector(".cs-theme"));
    await menu(byText(".cs-theme button", "Create token"), "Color");
    const token = doc().tokens.at(-1)!;
    await typeField(labeled<HTMLInputElement>("Name", document.querySelector(".ce-popover")!), "Accent");
    await view({ op: "save" });
    await typeField(labeled<HTMLInputElement>("Value", document.querySelector(".ce-popover")!), "#123456");
    await view({ op: "save" });
    ok("view save commits focused token fields", disk.read().tokens.some(t => t.id === token.id && t.name === "Accent" && t.value === "#123456"));
    await theme({ op: "token", id: null });
    await theme({ op: "token-search", query: "does not exist" });
    ok("token search filters the sidebar", !document.querySelector('[aria-label="Edit token Accent"]'));
    await theme({ op: "token", id: token.id });
    ok("view token opens its editor", !!document.querySelector('.ce-popover[aria-label="Color token"]'));
    await theme({ op: "token", id: null });
    await menu(labeled("Add token"), "Import from DESIGN.md");
    const importButton = byText('[role="dialog"] button', "Import tokens") as HTMLButtonElement;
    await until(() => !importButton.disabled);
    importButton.click();
    ok("Theme imports project colors", await until(() => doc().tokens.some(t => t.value === "#faf8f2")));
    await view({ op: "mode", mode: "Design" });
    await view({ op: "select", id: null });
    await selectOption(labeled("Bind Background to token"), "Accent");
    ok("page paint follows its token", doc().pages[0].background === "@" + token.id &&
      getComputedStyle(document.querySelector(".cs-board")!).backgroundColor !== "rgba(0, 0, 0, 0)");
    await view({ op: "undo" });
    await view({ op: "select", id: layer("Hero").id });
    labeled("Edit Fill").click();
    await frame();
    const fillType = async (type: string) => { byText('[aria-label="Fill type"] button', type).click(); await frame(); };
    await fillType("Linear");
    await selectOption(labeled("Bind Start color to token"), "Accent");
    const background = () => getComputedStyle(elOf("Hero")).backgroundImage;
    ok("linear gradient resolves the bound token on the board", background().includes("linear-gradient") && background().includes("18, 52, 86"));
    await fillType("Radial");
    ok("radial paint changes on the board", background().includes("radial-gradient"));
    await fillType("Image");
    const tile = document.createElement("canvas");
    tile.width = tile.height = 2;
    const blob = await new Promise<Blob>(resolve => tile.toBlob(b => resolve(b!)));
    const upload = new DataTransfer();
    upload.items.add(new File([blob], "tile.png", { type: "image/png" }));
    const picker = labeled<HTMLInputElement>("Fill image");
    picker.files = upload.files;
    picker.dispatchEvent(new Event("change", { bubbles: true }));
    ok("an image fill draws the selected file", await until(() => background().includes("data:image/png")));
    await closePaint();
    await menu(labeled("Add stroke"), "Border");
    await menu(labeled("Add effect"), "Drop shadow");
    await menu(labeled("Add effect"), "Layer filter");
    await view({ op: "save" });
    const css = getComputedStyle(elOf("Hero"));
    ok("stroke, shadow and filter paint and save", css.borderTopStyle === "solid" && css.boxShadow !== "none" &&
      css.filter.includes("blur") && ["Border", "Shadow", "Filter"].every(kind => onDisk("Hero").effects.some(e => e.kind === kind)));
    await view({ op: "undo" });
    ok("paint uses session undo", !onDisk("Hero").effects.some(e => e.kind === "Filter"));
    await view({ op: "redo" });

    await view({ op: "select", id: layer("Blob").id });
    labeled("Edit Fill").click();
    await frame();
    await fillType("Conic");
    (await typeField(labeled<HTMLInputElement>("Start color"), "#ec2147")).blur();
    await frame();
    (await typeField(labeled<HTMLInputElement>("End color"), "#ec2147")).blur();
    await frame();
    const area = elOf("Blob").getBoundingClientRect();
    const surface = document.querySelector(".cs-board")!.getBoundingClientRect();
    await canvasWindowPart("ask", { ...file, canvas: file.name, command: { group: "view",
      args: { op: "annotate", x: area.left + area.width / 2 - surface.left, y: area.top + area.height / 2 - surface.top,
        width: 4, height: 4, note: "Vector paint" } } });
    const vectorCrop = new Image();
    vectorCrop.src = readAnnotations("demo-canvas").at(-1)?.crop?.preview ?? "";
    await vectorCrop.decode();
    const pixel = document.createElement("canvas").getContext("2d")!;
    pixel.drawImage(vectorCrop, 0, 0);
    const rgba = [...pixel.getImageData(1, 1, 1, 1).data].join(",");
    ok("Ask captures the conic vector paint", rgba === "236,33,71,255", rgba);
    clearAnnotations("demo-canvas");
    await fillType("Linear");
    ok("vector gradients paint the path", !!elOf("Blob").querySelector("linearGradient stop") &&
      elOf("Blob").querySelector("path")?.getAttribute("fill")?.startsWith("url(") === true);
    await view({ op: "save" });
    await disk.draft(d => ({ ...d, tokens: d.tokens.map(t => t.id === token.id ? { ...t, value: "#aa0077" } : t) }));
    await until(() => !!document.querySelector("[data-testid=canvas-agent-notice]"));
    await view({ op: "mode", mode: "Theme" });
    const refusedToken = await Promise.resolve().then(() => theme({ op: "token", id: token.id })).then(() => "", String);
    ok("preview closes paint popovers and locks token editing", !document.querySelector(".cia-pop") &&
      !!document.querySelector(".cs-theme[inert]") && refusedToken.includes("locked"), refusedToken);
    await disk.drop();
    await view({ op: "mode", mode: "Design" });
    await reopen();
    await frame();
    ok("reopening restores paints and tokens", disk.read().tokens.some(t => t.id === token.id && t.value === "#123456") &&
      background().includes("data:image/png") && !!elOf("Blob").querySelector("linearGradient"));
  });

  await step("structure", async () => {
    // Earlier steps reopen the canvas, which draws a new board.
    const board = document.querySelector(".cs-board")!;
    const pageButton = (name: string) => [...document.querySelectorAll<HTMLElement>(".ce-page-name")].find((b) => b.textContent === name)!;
    const setInput = (input: HTMLInputElement, text: string) => {
      input.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    };
    const count = doc().pages.length;
    button("Add page").click();
    await frame();
    const name = document.querySelector<HTMLInputElement>('[aria-label="Page name"]');
    ok("Add page makes a page and opens its name", doc().pages.length === count + 1 && api().view().page === doc().pages.at(-1)!.id && !!name);
    if (name) {
      setInput(name, "Plans");
      key(name, "Enter");
      await frame();
    }
    ok("renaming a page lands", doc().pages.at(-1)!.name === "Plans", doc().pages.at(-1)!.name);
    key(pageButton("Plans"), "ArrowUp", { altKey: true });
    await frame();
    ok("⌥↑ moves a page up", doc().pages.at(-2)?.name === "Plans", doc().pages.map((p) => p.name).join(", "));
    await click(pageButton("Screens"));
    ok("a page row opens its page", api().view().page === doc().pages[0].id);

    const rect = (n: string) => {
      const r = elOf(n).getBoundingClientRect();
      return [r.left, r.top, r.width, r.height].map((v) => Math.round(v)).join(",");
    };
    const before = rect("Row 1") + " " + rect("Row 2");
    await click(row("Row 1"));
    await click(row("Row 2"), { shiftKey: true });
    ok("multi-layer inspector shows", !!document.querySelector('.cs-inspector [aria-label="Opacity"]'), selectedNames().join(", "));
    const opacity = document.querySelector<HTMLInputElement>('.cs-inspector [aria-label="Opacity"]');
    if (opacity) {
      setInput(opacity, "50%");
      opacity.blur();
      await frame();
    }
    ok("a multi-layer edit changes every layer", layer("Row 1").style.opacity === "50%" && layer("Row 2").style.opacity === "50%",
      [layer("Row 1").style.opacity, layer("Row 2").style.opacity].join(", "));
    const radius = document.querySelector<HTMLInputElement>('.cs-inspector [aria-label="Corner radius"]');
    if (radius) {
      setInput(radius, "9px");
      radius.blur();
      await frame();
    }
    ok("a multi-layer corner radius lands on both", layer("Row 1").style.borderRadius === "9px" && layer("Row 2").style.borderRadius === "9px",
      radius ? [layer("Row 1").style.borderRadius, layer("Row 2").style.borderRadius].join(", ") : "no Corner radius field");
    // The app binds ⌘G to open a notification on the document; a wrap must not reach it.
    let leaked = 0;
    const listen = () => leaked++;
    document.addEventListener("keydown", listen);
    key(board, "g", { metaKey: true, code: "KeyG" });
    document.removeEventListener("keydown", listen);
    await frame();
    ok("⌘G stops at the canvas", leaked === 0, `${leaked} reached the document`);
    const group = doc().elements.find((l) => l.id === api().view().selected[0]);
    ok("⌘G groups the selection", !!group?.group && layer("Row 1").parent === group.id && layer("Row 2").parent === group.id,
      group ? group.name : "nothing selected");
    ok("grouping leaves layers where they were", rect("Row 1") + " " + rect("Row 2") === before, before + " → " + rect("Row 1") + " " + rect("Row 2"));
    key(board, "z", { metaKey: true });
    await frame();
    await click(row("Card"));
    let passed = 0;
    const pass = () => passed++;
    document.addEventListener("keydown", pass);
    key(board, "g", { metaKey: true, code: "KeyG" });
    document.removeEventListener("keydown", pass);
    ok("⌘G with one layer stays the app's", passed === 1 && layer("Card").parent === layer("Home").id, `${passed} reached the document`);
    ok("undo unwraps", layer("Row 1").parent === layer("Home").id && !doc().elements.some((l) => l.id === group?.id));
    await click(row("Row 1"));
    await click(row("Row 2"), { shiftKey: true });
    key(board, "©", { metaKey: true, altKey: true, code: "KeyG" });
    await frame();
    const wrapper = doc().elements.find((l) => l.id === api().view().selected[0]);
    ok("⌥⌘G frames the selection", wrapper?.kind === "Frame" && !wrapper.group && layer("Row 1").parent === wrapper.id);
    key(board, "z", { metaKey: true });
    await frame();
    // Earlier steps reorder this auto layout, so its ends are read off the document as it is now.
    const variants = doc().elements.filter((l) => l.parent === layer("Icon variants").id);
    await click(row(variants[0].name));
    await click(row(variants.at(-1)!.name), { shiftKey: true });
    const elements = doc().elements.length;
    key(board, "g", { metaKey: true, code: "KeyG" });
    await frame();
    const refusal = document.querySelector(".cs-notice[role=alert]")?.textContent ?? "";
    ok("a wrap that would move auto layout is refused", doc().elements.length === elements && refusal.includes("auto layout"),
      `${refusal || "no notice"}, ${elements} → ${doc().elements.length}`);

    const paste = (data: DataTransfer) => board.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="#2393f1"/></svg>';
    key(board, "Escape");
    await frame();
    const was = doc().elements.length;
    const markup = new DataTransfer();
    markup.setData("text/plain", svg);
    paste(markup);
    ok("pasted SVG lands as layers", await until(() => doc().elements.length > was), `${was} → ${doc().elements.length}`);
    const pasted = doc().elements.find((l) => l.id === api().view().selected[0]);
    ok("the pasted layer is selected", !!pasted && pasted.parent === null, pasted?.name ?? "nothing selected");

    const png = await new Promise<Blob>((done) => {
      const c = document.createElement("canvas");
      c.width = c.height = 8;
      c.getContext("2d")!.fillRect(0, 0, 8, 8);
      c.toBlob((b) => done(b!), "image/png");
    });
    const files = new DataTransfer();
    files.items.add(new File([png], "dot.png", { type: "image/png" }));
    const { x, y } = center(board);
    const dropped = doc().elements.length;
    board.dispatchEvent(new DragEvent("drop", { dataTransfer: files, clientX: x, clientY: y, bubbles: true, cancelable: true }));
    ok("a dropped image lands as a layer", await until(() => doc().elements.length > dropped), `${dropped} → ${doc().elements.length}`);
    const image = doc().elements.find((l) => l.id === api().view().selected[0]);
    ok("the dropped image carries its fill", !!image && JSON.stringify(image).includes("data:image/png"), image?.name ?? "nothing selected");

    await click(row("Card"));
    ok("one layer shows Copy as SVG and Export", !!document.querySelector('.cs-inspector [aria-label="Copy as SVG"]') && !!document.querySelector('.cs-inspector [aria-label="Export selection"]'));

    // A preview opens over a saved file; unsaved edits would be the reader's, not the agent's base.
    await view({ op: "save" });
    await disk.draft(moved("Note", 1));
    const shown = await until(() => !!document.querySelector("[data-testid=canvas-agent-notice]"));
    const locked = doc().elements.length;
    const again = new DataTransfer();
    again.setData("text/plain", svg);
    paste(again);
    key(board, "g", { metaKey: true, code: "KeyG" });
    await new Promise((r) => setTimeout(r, 300));
    const pages = doc().pages.map((p) => p.name).join();
    key(pageButton("Plans"), "ArrowDown", { altKey: true });
    await click(pageButton("Poster"));
    const switched = api().view().page === doc().pages.find((p) => p.name === "Poster")?.id;
    await click(pageButton("Screens"));
    ok("a preview takes no paste, wrap or page edit", shown && doc().elements.length === locked && off(button("Add page")) && doc().pages.map((p) => p.name).join() === pages,
      `notice ${shown}, ${locked} → ${doc().elements.length}`);
    ok("a preview still switches pages", switched);
    await disk.drop();
    await frame();

    await click(button("Choose icon for Plans"));
    [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find((el) => el.textContent?.includes("flag"))?.click();
    await frame();
    ok("a page takes an icon", doc().pages.find((p) => p.name === "Plans")?.icon === "flag", String(doc().pages.find((p) => p.name === "Plans")?.icon));
    // A closing menu keeps pointer-events off the page, and the drag finds rows by point.
    await until(() => !document.querySelector('[role="menu"]') && document.body.style.pointerEvents !== "none");
    const from = pageButton("Plans"),
      onto = pageButton("Scratch").getBoundingClientRect();
    const start = center(from);
    pointer(from, "pointerdown", start.x, start.y);
    pointer(from, "pointermove", start.x, onto.bottom - 3);
    pointer(from, "pointerup", start.x, onto.bottom - 3);
    await frame();
    ok("dragging a page moves it", doc().pages.map((p) => p.name).join(", ") === "Screens, Poster, Scratch, Plans", doc().pages.map((p) => p.name).join(", "));

    await click(row("Card"));
    const clipboard = navigator.clipboard as Clipboard & { writeText: (text: string) => Promise<void> };
    let copied = "";
    clipboard.writeText = async (text: string) => void (copied = text);
    key(board, "c", { metaKey: true, shiftKey: true, code: "KeyC" });
    await until(() => !!copied, 1500);
    delete (clipboard as { writeText?: unknown }).writeText;
    ok("⌘⇧C copies the layer as SVG", copied.trimStart().startsWith("<svg"), copied.slice(0, 40) || "nothing copied");
    const input = document.querySelector<HTMLInputElement>("[data-testid=canvas-import-input]");
    let picking = false;
    input?.addEventListener("click", (e) => { picking = true; e.preventDefault(); }, { once: true });
    key(board, "k", { metaKey: true, shiftKey: true, code: "KeyK" });
    await frame();
    ok("⌘⇧K opens the file picker", picking);
    const click0 = HTMLAnchorElement.prototype.click;
    let downloaded = "";
    HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) { downloaded = this.download; };
    await click(button("Export selection"));
    [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) => el.textContent === "SVG")?.click();
    await until(() => !!downloaded, 1500);
    HTMLAnchorElement.prototype.click = click0;
    ok("Export saves the layer as SVG", downloaded === "Card.svg", downloaded || "nothing saved");

    await view({ op: "save" });
    await reopen();
    await frame();
    const saved = disk.read();
    ok("pages and imports survive reopen", saved.pages.map((p) => p.name).join(", ") === "Screens, Poster, Scratch, Plans" &&
      saved.pages.find((p) => p.name === "Plans")?.icon === "flag" && saved.elements.some((l) => JSON.stringify(l).includes("data:image/png")) &&
      doc().pages.map((p) => p.name).join(", ") === "Screens, Poster, Scratch, Plans", saved.pages.map((p) => p.name + (p.icon ? ` (${p.icon})` : "")).join(", "));
  });

  await step("vector camera", async () => {
    // Point handles sit on the path itself, through zoom and pan.
    const blob = elOf("Blob");
    await click(row("Blob"));
    const c = center(blob);
    blob.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true, clientX: c.x, clientY: c.y }));
    await frame();
    const drift = () => {
      const svg = elOf("Blob").querySelector("svg")!;
      const first = editablePaths(layer("Blob").path!.d)[0].points[0];
      const want = new DOMPoint(first.x, first.y).matrixTransform(svg.getScreenCTM()!);
      const handle = document.querySelector('[aria-label="Vector controls"] [data-vpoint="0"]');
      if (!handle) return Infinity;
      const got = center(handle);
      return Math.round(Math.hypot(got.x - want.x, got.y - want.y) * 10) / 10;
    };
    const opened = drift();
    const v = api().viewport.get();
    // Trackpad gestures: a pinch arrives as a ctrl-wheel, a two-finger scroll as a plain one.
    const wheel = async (init: WheelEventInit) => {
      for (let i = 0; i < 6; i++) board.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, clientX: c.x, clientY: c.y, ...init }));
      await frame();
      await nextFrame();
    };
    await wheel({ ctrlKey: true, deltaY: -20 });
    const zoomed = drift();
    await wheel({ deltaX: 30, deltaY: 20 });
    const panned = drift();
    key(board, "Escape");
    api().write((d) => ({ ...d, elements: d.elements.map((l) => (l.name === "Blob" ? { ...l, style: { ...l.style, rotate: "30deg" } } : l)) }));
    await frame();
    elOf("Blob").dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true, clientX: center(elOf("Blob")).x, clientY: center(elOf("Blob")).y }));
    await frame();
    const rotated = drift();
    key(board, "Escape");
    key(board, "z", { metaKey: true });
    await frame();
    ok("point handles follow zoom, pan and rotation", opened < 1 && zoomed < 1 && panned < 1 && rotated < 1, `opened ${opened}px, zoomed ${zoomed}px, panned ${panned}px, rotated ${rotated}px off, zoom ${v.zoom.toFixed(2)} → ${api().viewport.get().zoom.toFixed(2)}`);
    key(board, "Escape");
    api().viewport.setViewport(v);
    await frame();
  });

  await step("vector tools", async () => {
    // A page of its own at 100%, so canvas units are board pixels and nothing is in the way.
    api().write((d) => ({ ...d, pages: [...d.pages, { id: "vectors", name: "Vectors", background: "#e4e2dd" }] }));
    api().setPage("vectors");
    await frame();
    await nextFrame();
    api().viewport.setViewport({ x: 0, y: 0, zoom: 1 });
    await frame();
    const board = document.querySelector(".cs-board")!;
    const b = board.getBoundingClientRect();
    const at = (x: number, y: number) => ({ x: b.left + x, y: b.top + y });
    const press = async (el: Element, x: number, y: number) => {
      const p = at(x, y);
      for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) pointer(el, type, p.x, p.y);
      await frame();
    };
    const newest = () => doc().elements.filter((l) => l.page === "vectors").at(-1);
    const selectedLayer = () => doc().elements.find((l) => l.id === api().view().selected[0]);
    const points = (name: string) => editablePaths(layer(name).path!.d).reduce((n, s) => n + s.points.length, 0);

    key(board, "o");
    await frame();
    const release = await hold(board, at(100, 100), 120, 80);
    const outline = document.querySelector<SVGElement>(".cs-draft");
    ok("a drag draws its outline", !!outline && getComputedStyle(outline).display !== "none" && outline.style.width === "120px", outline?.getAttribute("style") ?? "none");
    await release();
    const ellipse = newest();
    ok("O drags an ellipse to size", ellipse?.kind === "Vector" && ellipse.name === "Ellipse 1" && ellipse.x === 100 && ellipse.path?.width === 120 && ellipse.path.height === 80,
      ellipse ? `${ellipse.name} at ${ellipse.x},${ellipse.y} ${ellipse.path?.width}×${ellipse.path?.height}` : "nothing drawn");
    ok("the drawn layer is selected and the tool goes back to Move", selectedLayer()?.id === ellipse?.id && api().view().tool === "select");
    const se = document.querySelector('.cs-handle[data-resize-handle="se"]');
    if (se) await drag(se, center(se), 40, 20);
    const grown = doc().elements.find((l) => l.id === ellipse?.id);
    ok("resizing a vector resizes its path", !!grown?.path && grown.style.width === "160px" && grown.path.width === 160 && grown.path.height === 100,
      grown ? `box ${grown.style.width}×${grown.style.height}, path ${grown.path?.width}×${grown.path?.height}${se ? "" : ", no se handle"}` : "gone");

    key(board, "l");
    await drag(board, at(100, 250), 150, 0);
    ok("L drags a line", newest()?.name === "Line 1" && newest()?.path?.width === 150, newest()?.name ?? "nothing");
    key(board, "R", { shiftKey: true });
    ok("a shifted key with no tool of its own picks the plain one", api().view().tool === "Rectangle", api().view().tool);
    key(board, "L", { shiftKey: true });
    ok("⇧L picks Arrow", api().view().tool === "Arrow", api().view().tool);
    await drag(board, at(100, 300), 150, 40);
    ok("an arrow carries its head", newest()?.name === "Arrow 1" && (newest()?.path?.d.match(/M/g)?.length ?? 0) >= 2, newest()?.path?.d ?? "");

    key(board, "r");
    await drag(board, at(300, 160), -90, -60);
    const rect = newest();
    ok("a drag up and left sizes a rectangle from where it ended", rect?.kind === "Rectangle" && rect.x === 210 && rect.y === 100 && rect.style.width === "90px" && rect.style.height === "60px",
      rect ? `${rect.x},${rect.y} ${rect.style.width}×${rect.style.height}` : "nothing");
    key(board, "f");
    await press(board, 450, 100);
    ok("a click places a frame at its default size", newest()?.kind === "Frame" && newest()?.x === 450 && parseFloat(newest()!.style.width) > 1);

    await click(button("Shapes tools"));
    [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find((el) => el.textContent?.includes("Polygon"))?.click();
    await frame();
    ok("the Shapes menu picks Polygon and the slot shows it", api().view().tool === "Polygon" && !!document.querySelector('.cs-toolbar [aria-label="Polygon"]'), api().view().tool);
    await drag(board, at(600, 100), 100, 100);
    const sides = document.querySelector<HTMLInputElement>('.cs-inspector input[aria-label="Sides"]');
    if (sides) {
      sides.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(sides, "6");
      sides.dispatchEvent(new Event("input", { bubbles: true }));
      key(sides, "Enter");
      sides.blur();
      await frame();
    }
    ok("Sides changes a polygon's count", newest()?.shape?.count === 6, sides ? String(newest()?.shape?.count) : "no Sides field");
    const polygon = newest()!.id;
    key(board, "z", { metaKey: true });
    await frame();
    key(board, "z", { metaKey: true });
    await frame();
    ok("undo takes a drawn shape back", !doc().elements.some((l) => l.id === polygon));
    await click(button("Shapes tools"));
    [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find((el) => el.textContent?.includes("Star"))?.click();
    await frame();
    await drag(board, at(600, 100), 100, 100);
    const star = newest();
    ok("the Star tool draws a star", star?.shape?.kind === "Star" && star.name.startsWith("Star ") && !!star.path, star?.name ?? "nothing");
    key(board, "z", { metaKey: true });
    await frame();
    ok("undo takes the star back", !doc().elements.some((l) => l.id === star?.id));

    key(board, "p");
    // The overlay reads the tool from its render, so the press waits for one.
    await frame();
    await press(board, 100, 400);
    await press(board, 200, 460);
    await press(board, 300, 400);
    key(board, "Enter");
    await frame();
    const pen = newest();
    ok("Pen clicks a path and Enter ends it", pen?.kind === "Vector" && !!pen.path && points(pen.name) === 3 && api().view().tool === "select",
      pen ? `${pen.name}, ${pen.path ? points(pen.name) : 0} points` : "nothing");
    key(board, "P", { shiftKey: true });
    await frame();
    const before = doc().elements.length;
    await drag(board, at(400, 400), 200, 60);
    ok("⇧P draws with the pencil", doc().elements.length === before + 1 && !!newest()?.path, newest()?.name ?? "nothing");

    if (pen) {
      const target = elOf(pen.name);
      const c = center(target);
      await click(target);
      target.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true, clientX: c.x, clientY: c.y }));
      await frame();
      const anchors = () => document.querySelectorAll('[aria-label="Vector controls"] [data-vpoint]:not([data-side])');
      ok("double-click opens point editing", anchors().length === 3 && board.hasAttribute("data-vector-editing"), `${anchors().length} anchors`);
      const d0 = layer(pen.name).path!.d;
      const first = anchors()[0];
      if (first) await drag(first, center(first), 0, 30);
      ok("dragging an anchor moves the point", layer(pen.name).path!.d !== d0, layer(pen.name).path!.d);
      const middle = anchors()[1];
      if (middle) await click(middle);
      key(board, "Backspace", { shiftKey: true });
      await frame();
      ok("⇧Backspace deletes the picked point and heals the path", points(pen.name) === 2, String(points(pen.name)));
      const segment = document.querySelector('[aria-label="Vector controls"] [data-vseg="0"]');
      const dblclick = (el: Element) => {
        const c = center(el);
        el.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true, clientX: c.x, clientY: c.y }));
      };
      if (segment) dblclick(segment);
      await frame();
      const inserted = networkOf(layer(pen.name).path!).vertices.at(-1)!;
      const box = layer(pen.name).path!;
      ok("double-clicking a segment adds a point where it was pressed",
        points(pen.name) === 3 && inserted.x > box.width * 0.3 && inserted.x < box.width * 0.7,
        `${points(pen.name)} points, new one at ${inserted.x.toFixed(1)} of ${box.width}`);
      // A new point is the network's newest vertex.
      const added = anchors()[anchors().length - 1];
      if (added) dblclick(added);
      await frame();
      ok("double-clicking a point makes it a curve", /C/.test(layer(pen.name).path!.d), layer(pen.name).path!.d);
      const d1 = layer(pen.name).path!.d;
      if (anchors()[0]) await click(anchors()[0]);
      key(board, "ArrowRight", { shiftKey: true });
      await frame();
      ok("arrows nudge the picked point", layer(pen.name).path!.d !== d1, layer(pen.name).path!.d);
      key(board, "p");
      await frame();
      // Pen draws on from a vertex with one segment, an end of the open path.
      const ends = vertexDegrees(networkOf(layer(pen.name).path!));
      const end = anchors()[ends.findIndex((n) => n === 1)];
      if (end) await click(end);
      await press(board, 420, 300);
      key(board, "Enter");
      await frame();
      ok("Pen extends an open path from its end", points(pen.name) === 4, String(points(pen.name)));
      ok("Enter leaves point editing", !anchors().length && !board.hasAttribute("data-vector-editing"));
    }
    const edited = pen && layer(pen.name).path!.d;

    await view({ op: "save" });
    await disk.draft(moved("Note", 1));
    await until(() => !!document.querySelector("[data-testid=canvas-agent-notice]"));
    key(board, "p");
    ok("a preview keeps the drawing tools off", api().view().tool === "select" && off(button("Shapes tools")));
    await disk.drop();
    await reopen();
    await frame();
    const saved = disk.read().elements.filter((l) => l.page === "vectors").map((l) => l.name);
    ok("point edits survive reopen", !!pen && disk.read().elements.find((l) => l.id === pen.id)?.path?.d === edited, edited ?? "no pen path");
    ok("drawn layers survive reopen", ["Ellipse", "Line", "Arrow", "Rectangle"].every((n) => saved.some((name) => name.startsWith(n + " "))) && saved.length >= 7, saved.join(", "));
  });
  await step("video", async () => {
    api().write((d) => ({ ...d, pages: [...d.pages, { id: "videos", name: "Videos", background: "#e4e2dd" }] }));
    api().setPage("videos");
    await frame();
    await new Promise((r) => setTimeout(r, 50));
    api().viewport.setViewport({ x: 0, y: 0, zoom: 1 });
    await frame();
    const board = document.querySelector(".cs-board")!;
    // A short red clip, recorded here so the check needs no file of its own.
    const canvas = document.createElement("canvas");
    canvas.width = 160;
    canvas.height = 90;
    const paint = () => {
      const ctx = canvas.getContext("2d")!;
      ctx.fillStyle = "#e0201c";
      ctx.fillRect(0, 0, 160, 90);
    };
    paint();
    const recorder = new MediaRecorder(canvas.captureStream(30), { mimeType: "video/webm" });
    const chunks: Blob[] = [];
    recorder.ondataavailable = (e) => chunks.push(e.data);
    const timer = setInterval(paint, 30);
    recorder.start();
    await new Promise((r) => setTimeout(r, 700));
    const stopped = new Promise((r) => (recorder.onstop = r));
    recorder.stop();
    await stopped;
    clearInterval(timer);
    const files = new DataTransfer();
    files.items.add(new File(chunks, "clip.webm", { type: "video/webm" }));
    const b = board.getBoundingClientRect();
    board.dispatchEvent(new DragEvent("drop", { dataTransfer: files, clientX: b.left + 300, clientY: b.top + 200, bubbles: true, cancelable: true }));
    const landed = await until(() => doc().elements.some((l) => l.page === "videos" && l.kind === "Video"), 8000);
    const clip = doc().elements.find((l) => l.page === "videos" && l.kind === "Video");
    ok("a dropped video lands as a video layer", landed && !!clip?.video?.startsWith("data:video/webm"), clip?.name ?? "nothing");
    if (!clip) return;
    await frame();
    const video = () => elOf(clip.name).querySelector("video")!;
    ok("the board draws the video, not a placeholder", !!video() && !elOf(clip.name).querySelector(".cs-placeholder"));
    await click(row(clip.name));
    ok("a selected video shows its controls", video().hasAttribute("controls"));

    const r = video().getBoundingClientRect();
    const x0 = layer(clip.name).x;
    await drag(video(), { x: r.left + r.width / 2, y: r.bottom - 6 }, 40, 0);
    ok("a press on the control bar does not drag the layer", layer(clip.name).x === x0, `x ${x0} → ${layer(clip.name).x}`);
    // A short clip is mostly control bar, so the body press goes near its top.
    await drag(video(), { x: r.left + r.width / 2, y: r.top + 8 }, 40, 0);
    ok("dragging the video's body moves the layer", layer(clip.name).x !== x0, `x ${x0} → ${layer(clip.name).x}`);
    // Turned a quarter, the control bar runs down the left side on screen.
    api().write((d) => ({ ...d, elements: d.elements.map((l) => (l.id === clip.id ? { ...l, style: { ...l.style, rotate: "90deg" } } : l)) }));
    await frame();
    const turned = video().getBoundingClientRect(),
      x1 = layer(clip.name).x,
      y1 = layer(clip.name).y,
      zoomNow = api().viewport.get().zoom;
    await drag(video(), { x: turned.left + turned.width / 2 - (video().offsetHeight / 2 - 6) * zoomNow, y: turned.top + turned.height / 2 }, 0, 40);
    ok("on a turned video the control bar still works it", layer(clip.name).x === x1 && layer(clip.name).y === y1, `at ${x1},${y1} → ${layer(clip.name).x},${layer(clip.name).y}`);
    api().write((d) => ({ ...d, elements: d.elements.map((l) => (l.id === clip.id ? { ...l, style: { ...l.style, rotate: "0deg" } } : l)) }));
    await frame();

    video().muted = true;
    await video().play().catch(() => {});
    const playing = !video().paused;
    key(board, "Escape");
    await frame();
    ok("deselecting pauses the video and hides its controls", playing && video().paused && !video().hasAttribute("controls"), `playing ${playing}, paused ${video().paused}`);

    await click(row(clip.name));
    video().focus();
    key(video(), "Backspace");
    await frame();
    ok("keys on a focused video stay with it", doc().elements.some((l) => l.id === clip.id));

    await until(() => video().readyState >= 2, 3000);
    // The pane may be narrow, so the clip is brought to the board's corner before Ask looks.
    api().viewport.setViewport({ x: 20 - layer(clip.name).x, y: 20 - layer(clip.name).y, zoom: 1 });
    await frame();
    const area = video().getBoundingClientRect();
    const surface = document.querySelector(".cs-board")!.getBoundingClientRect();
    const spot = { x: Math.round(area.left + area.width / 2 - surface.left), y: Math.round(area.top + area.height / 3 - surface.top) };
    const asked = await (canvasWindowPart("ask", { ...file, canvas: file.name, command: { group: "view",
      args: { op: "annotate", ...spot, width: 4, height: 4, note: "Video" } } }) as Promise<unknown>).then(() => "", (e: unknown) => `${e} at ${spot.x},${spot.y} on a ${Math.round(surface.width)}×${Math.round(surface.height)} board`);
    if (asked) throw Error(asked);
    const crop = new Image();
    crop.src = readAnnotations("demo-canvas").at(-1)?.crop?.preview ?? "";
    await crop.decode().catch(() => {});
    const pixel = document.createElement("canvas").getContext("2d")!;
    pixel.drawImage(crop, 0, 0);
    const [red, green, blue] = pixel.getImageData(1, 1, 1, 1).data;
    ok("Ask captures what the video shows", red > 180 && green < 80 && blue < 80, `${red},${green},${blue}`);
    clearAnnotations("demo-canvas");

    await view({ op: "save" });
    await reopen();
    await frame();
    ok("a video survives reopen", disk.read().elements.find((l) => l.id === clip.id)?.video === clip.video);
    // An agent's new video stays under its skeleton until the agent's cursor has reached it.
    await disk.draft((d) => ({ ...d, elements: [...d.elements, { ...d.elements.find((l) => l.id === clip.id)!, id: "agent-clip", name: "Agent clip", x: 40 }] }));
    api().setPage("videos");
    await until(() => !!document.querySelector('[data-layer="agent-clip"][data-building]'), 3000);
    const building = document.querySelector<HTMLElement>('[data-layer="agent-clip"][data-building] > .cs-video');
    ok("a video an agent is still building stays hidden", !!building && getComputedStyle(building).visibility === "hidden", building ? getComputedStyle(building).visibility : "no skeleton");
    await disk.drop();
    await until(() => !document.querySelector('[data-layer="agent-clip"]'), 3000);

    api().setPage("videos");
    await frame();
    api().write((d) => ({ ...d, elements: d.elements.map((l) => (l.id === clip.id ? { ...l, video: "data:video/mp4;base64,AAAA" } : l)) }));
    const said = await until(() => !!elOf(clip.name).querySelector(".cs-placeholder")?.textContent?.includes("can’t be played"), 3000);
    ok("a video the browser cannot play says so", said);
  });

  // CBN-352's measurement, apart from step 9's so it runs alone: `?large=N&only=large-zoom`.
  await step("large-zoom", async () => {
    const n = doc().elements.filter((l) => l.page === "page-large").length;
    if (!n) return;
    const paint = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    await reopen();
    await until(() => document.querySelectorAll(".cs-board .cs-layer").length > 0, 180000);
    await paint();
    // A reader's zoom, fast: three round trips from 100% to the 5% floor and back, the way a hand
    // does it. `perFrame` is what one frame of the gesture sends: a wheel flick is several notches
    // of 100 (the SDK takes 50 of each, ×0.6), a pinch two small ctrl+wheels, a key one press.
    // "Work" is the handlers plus the style and layout they leave; a frame adds React's deferred
    // render and paint; "settled" is how long after the gesture's last event a frame still ran long.
    const one = (n: number) => (n < 10 ? n.toFixed(1) : String(Math.round(n)));
    const med = (xs: number[]) => (xs.length ? [...xs].sort((a, b) => a - b)[xs.length >> 1] : 0);
    const zoomGesture = async (perFrame: (out: boolean) => void) => {
      const work: number[] = [], frames: number[] = [], settled: number[] = [], moving: [number, number][] = [];
      type Long = { startTime: number; duration: number; styleAndLayoutStart: number; scripts: { duration: number }[] };
      const long: Long[] = [];
      const watch = new PerformanceObserver((list) => long.push(...(list.getEntries() as unknown as Long[])));
      try {
        watch.observe({ type: "long-animation-frame", buffered: false });
      } catch {
        /* not every engine has it */
      }
      let most = 0;
      const t0 = performance.now();
      for (let trip = 0; trip < 3; trip++) {
        for (const out of [true, false]) {
          const from = performance.now();
          for (let i = 0; i < 40 && (out ? api().viewport.get().zoom > 0.051 : api().viewport.get().zoom < 1); i++) {
            const t = performance.now();
            perFrame(out);
            void document.body.offsetHeight;
            work.push(performance.now() - t);
            await paint();
            frames.push(performance.now() - t);
            most = Math.max(most, document.querySelectorAll(".cs-board .cs-layer").length);
          }
          const end = performance.now();
          moving.push([from, end]);
          let last = end;
          for (let prev = end; performance.now() - end < 1000; ) {
            await new Promise((res) => requestAnimationFrame(res));
            const now = performance.now();
            if (now - prev > 25) last = now;
            prev = now;
          }
          settled.push(last - end);
        }
      }
      watch.disconnect();
      // Long frames split by when they ran, and into script against the frame's own style, layout and paint.
      const split = (during: boolean) => {
        const xs = long.filter((f) => moving.some(([a, b]) => f.startTime >= a && f.startTime < b) === during);
        const script = xs.flatMap((f) => f.scripts).reduce((s, x) => s + x.duration, 0);
        const render = xs.reduce((s, f) => s + (f.startTime + f.duration - f.styleAndLayoutStart), 0);
        return `${xs.length} long (script ${Math.round(script)}ms, style/layout/paint ${Math.round(render)}ms)`;
      };
      return `${frames.length} frames in ${Math.round(performance.now() - t0 - settled.length * 1000)}ms: frame median ${one(med(frames))}ms, worst ${one(Math.max(...frames))}ms; work median ${one(med(work))}ms; settled after ${one(med(settled))}ms median, ${one(Math.max(...settled))}ms worst; gesture ${split(true)}, after ${split(false)}; up to ${most} layers drawn`;
    };
    const zoomSuite = async () => {
      const board = document.querySelector<HTMLElement>(".cs-board")!;
      const r = board.getBoundingClientRect();
      const wheel = (deltaY: number) => board.dispatchEvent(new WheelEvent("wheel", {
        deltaY, ctrlKey: true, clientX: r.left + r.width * 0.4, clientY: r.top + r.height * 0.4, bubbles: true, cancelable: true,
      }));
      const key = (k: string) => board.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
      type Sampled = { frames: { name: string; line?: number }[]; stacks: { frameId: number; parentId?: number }[]; samples: { stackId?: number }[] };
      const Sampler = (window as unknown as { Profiler?: new (o: object) => { stop(): Promise<Sampled> } }).Profiler;
      // Only the probe's preview server sends the Document-Policy that allows profiling; elsewhere
      // the constructor throws, and the step measures without a profile.
      let sampler: InstanceType<NonNullable<typeof Sampler>> | undefined;
      try {
        sampler = Sampler && new Sampler({ sampleInterval: 1, maxBufferSize: 200000 });
      } catch {
        sampler = undefined;
      }
      const start = api().viewport.get();
      ok("large: zoom, wheel flick", true, await zoomGesture((out) => [0, 1, 2].forEach(() => wheel(out ? 100 : -100))));
      api().viewport.setViewport(start);
      await paint();
      ok("large: zoom, pinch", true, await zoomGesture((out) => [0, 1].forEach(() => wheel(out ? 12 : -12))));
      api().viewport.setViewport(start);
      await paint();
      ok("large: zoom, keys", true, await zoomGesture((out) => key(out ? "-" : "+")));
      api().viewport.setViewport(start);
      await paint();
      if (!sampler) return;
      // Self and inclusive samples per function, so a slow zoom names where its time went.
      const p = await sampler.stop();
      const self = new Map<string, number>(), total = new Map<string, number>();
      const name = (id: number) => `${p.frames[id].name || "(anonymous)"}:${p.frames[id].line ?? ""}`;
      for (const s of p.samples) {
        if (s.stackId === undefined) continue;
        const top = name(p.stacks[s.stackId].frameId);
        self.set(top, (self.get(top) ?? 0) + 1);
        const seen = new Set<string>();
        for (let id: number | undefined = s.stackId; id !== undefined; id = p.stacks[id].parentId) seen.add(name(p.stacks[id].frameId));
        for (const n of seen) total.set(n, (total.get(n) ?? 0) + 1);
      }
      const top = (m: Map<string, number>) => [...m].sort((a, b) => b[1] - a[1]).slice(0, 14).map(([n, c]) => `${n} ${c}`).join(" | ");
      ok("large: zoom profile, self", true, `${p.samples.length} samples: ${top(self)}`);
      ok("large: zoom profile, inclusive", true, top(total));
    };
    await zoomSuite();
  });

  // Step 9's measurement: only with `?large=N`, which puts the page this reads first. Every line
  // passes; the numbers are the point. Read them off a production build, since React's
  // development build spends seconds of its own on a page this size.
  await step("large", async () => {
    const n = doc().elements.filter((l) => l.page === "page-large").length;
    if (!n) return;
    const paint = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const drawn = () => document.querySelectorAll(".cs-board .cs-layer").length;
    type Script = { duration: number; forcedStyleAndLayoutDuration?: number };
    type Frame = { duration: number; styleAndLayoutStart: number; startTime: number; scripts: Script[] };
    // Long animation frames split a slow change into script, forced layout, and the frame's own style and layout.
    const traced = async (action: () => void) => {
      const frames: Frame[] = [];
      const watch = new PerformanceObserver((list) => frames.push(...(list.getEntries() as unknown as Frame[])));
      try {
        watch.observe({ type: "long-animation-frame", buffered: false });
      } catch {
        /* not every engine has it */
      }
      const t0 = performance.now();
      action();
      await paint();
      const total = Math.round(performance.now() - t0);
      await new Promise((r) => setTimeout(r, 100));
      watch.disconnect();
      const scripts = frames.flatMap((f) => f.scripts);
      const script = Math.round(scripts.reduce((sum, x) => sum + x.duration, 0));
      const forced = Math.round(scripts.reduce((sum, x) => sum + (x.forcedStyleAndLayoutDuration ?? 0), 0));
      const layout = Math.round(frames.reduce((sum, f) => sum + (f.startTime + f.duration - f.styleAndLayoutStart), 0));
      return `${total}ms: script ${script}ms (forced layout ${forced}ms), style, layout and paint ${layout}ms`;
    };
    const steps = async (count: number, move: (i: number) => void) => {
      const frames: number[] = [];
      for (let i = 0; i < count; i++) {
        const t0 = performance.now();
        move(i);
        await paint();
        frames.push(performance.now() - t0);
      }
      frames.sort((a, b) => a - b);
      return `median ${Math.round(frames[frames.length >> 1])}ms, worst ${Math.round(frames[frames.length - 1])}ms a frame`;
    };
    const pan = () => api().viewport.setViewport({ ...api().viewport.get(), x: api().viewport.get().x - 12 });

    const t0 = performance.now();
    await reopen();
    await until(() => drawn() > 0, 180000);
    await paint();
    const heap = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize;
    const view = api().viewport.get();
    ok("large: open", true, `${n} layers, ${drawn()} drawn at ${Math.round(view.zoom * 100)}%, ${document.querySelectorAll(".cs-board *").length} nodes, ${Math.round(performance.now() - t0)}ms${heap ? `, heap ${Math.round(heap / 1e6)}MB` : ""}`);
    // Fitted on purpose, as Zoom to fit does once the reader agrees: the slow case, measured apart.
    const t1 = performance.now();
    api().fit();
    await until(() => drawn() >= Math.min(n, 5000), 180000);
    await paint();
    ok("large: fit", true, `${drawn()} drawn in ${Math.round(performance.now() - t1)}ms`);
    ok("large: pan, fitted", true, await steps(20, pan));

    api().viewport.setViewport({ x: 0, y: 0, zoom: 1 });
    await paint();
    await paint();
    ok("large: at 100%", true, `${drawn()} of ${n} layers drawn, ${document.querySelectorAll(".cs-rows > .cs-row").length} rows`);
    const v = api().viewport.get();
    ok("large: pan, traced", true, await traced(pan));
    ok("large: pan", true, await steps(30, pan));
    ok("large: zoom", true, await steps(20, (i) => api().viewport.setViewport({ ...api().viewport.get(), zoom: v.zoom * (1 + (i % 2 ? -0.1 : 0.1)) })));
    api().viewport.setViewport(v);
    await paint();

    const [first, second] = doc().elements.filter((l) => l.page === "page-large").map((l) => l.id);
    ok("large: select", true, await traced(() => api().select([first])));
    ok("large: switch selection", true, await traced(() => api().select([second])));
    ok("large: deselect", true, await traced(() => api().select([])));
    ok("large: tool change", true, await traced(() => api().setTool("hand")));
    api().setTool("select");
    await paint();
    ok("large: edit", true, await traced(() => api().write((d) => ({ ...d, elements: d.elements.map((l) => (l.id === first ? { ...l, x: l.x + 4 } : l)) }))));
    const el = document.querySelector<HTMLElement>(`.cs-board [data-layer="${first}"]`);
    if (el) {
      const t1 = performance.now();
      await drag(el, center(el), 30, 0);
      await paint();
      ok("large: drag", true, `${Math.round(performance.now() - t1)}ms for a ten-step drag`);
    }
  });

  return out;
}
