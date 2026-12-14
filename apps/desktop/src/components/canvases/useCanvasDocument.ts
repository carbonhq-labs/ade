import { useEffect, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { watchDocs } from "@/lib/servers";
import { canvasKey, canvasPath, type CanvasFile } from "@/lib/canvasFile";
import { listen, qualify, serverOfPath } from "@/lib/transport";
import { readCanvas, readCanvasWithPreview, sharedCanvas } from "./canvasWire";
import { checkCanvasImportSize } from "./canvasSave";
import { CanvasSaveClient } from "./canvasSaveClient";
import { duplicateLayer, readDocument, type Document, type Layer } from "./document";

type Snapshot = {
  doc: Document | null;
  preview: Document | null;
  /** The session drafting `preview`, where the server says. */
  previewOwner: string | null;
  error: string;
  saving: boolean;
  conflict: boolean;
};
const open = new Map<string, CanvasSession>();

/// Canvases no editor shows any more, oldest first, kept parsed with their save worker: switching
/// back paints at once, and the read that follows compares rather than parses. Released, a 30MB
/// canvas was read and parsed again on every switch (#400).
const parked: CanvasSession[] = [];
const PARKED_COUNT = 3;
const PARKED_CHARS = 64 << 20;
// Unviewed this long, a parked canvas goes too, which also lets go of one whose project left.
const PARKED_MS = 10 * 60_000;

function trimParked() {
  let chars = parked.reduce((n, s) => n + s.chars, 0);
  while (parked.length > PARKED_COUNT || (parked.length && chars > PARKED_CHARS)) {
    const oldest = parked.shift()!;
    chars -= oldest.chars;
    oldest.drop();
  }
}

/// Lets every parked canvas go, worker and all.
export function releaseParkedCanvases() {
  while (parked.length) parked.shift()!.drop();
}

const watchedCanvases = new Map<symbol, string>();
const updateCanvasWatch = () => watchDocs("canvas", [...new Set(watchedCanvases.values())]);

export class CanvasSession {
  private snapshot: Snapshot = { doc: null, preview: null, previewOwner: null, error: "", saving: false, conflict: false };
  private listeners = new Set<() => void>();
  private writer: CanvasSaveClient | null = null;
  private persisted: Document | null = null;
  private conflictRevision: string | null = null;
  private timer?: ReturnType<typeof setTimeout>;
  private group: string | Element | null = null;
  private input: Element | null = null;
  private groupedAt = 0;
  private reading: Promise<void> | null = null;
  private writing: Promise<void> | null = null;
  private refreshAgain = false;
  private history: Document[] = [];
  private future: Document[] = [];
  private loading = false;
  private discardingDraft = false;
  private archived = false;
  /** The saved file's length, what parking it costs. */
  chars = 0;
  private expiry?: ReturnType<typeof setTimeout>;
  constructor(public file: CanvasFile) {}
  private key() {
    return (this.archived ? "archive:" : "") + canvasKey(this.file);
  }
  relocate(file: CanvasFile, archived: boolean) {
    open.delete(this.key());
    this.file = file;
    this.archived = archived;
    open.set(this.key(), this);
    if (this.reading) this.refreshAgain = true;
    if (this.snapshot.doc !== this.persisted && !this.snapshot.conflict) void this.flush();
  }
  get = () => this.snapshot;
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    clearTimeout(this.expiry);
    const at = parked.indexOf(this);
    if (at >= 0) parked.splice(at, 1);
    return () => {
      this.listeners.delete(fn);
      queueMicrotask(() => {
        if (!this.listeners.size && this.timer) void this.flush();
        this.release();
      });
    };
  };
  private release() {
    const key = this.key();
    if (
      !this.listeners.size &&
      !this.loading &&
      !this.reading &&
      !this.writing &&
      this.snapshot.doc === this.persisted &&
      open.get(key) === this
    ) {
      if (!this.snapshot.doc) return this.drop();
      const at = parked.indexOf(this);
      if (at >= 0) parked.splice(at, 1);
      parked.push(this);
      clearTimeout(this.expiry);
      this.expiry = setTimeout(() => {
        const at = parked.indexOf(this);
        if (at >= 0) parked.splice(at, 1).forEach((s) => s.drop());
      }, PARKED_MS);
      trimParked();
    }
  }
  /** Forgets the session, so the next open reads the file again. */
  drop() {
    clearTimeout(this.expiry);
    const key = this.key();
    if (open.get(key) === this) open.delete(key);
    this.writer?.dispose();
    this.writer = null;
  }
  private update(change: Partial<Snapshot>) {
    this.snapshot = { ...this.snapshot, ...change };
    this.listeners.forEach((fn) => fn());
  }
  private args() {
    const { project: projectPath, folder, name } = this.file;
    return { projectPath, folder, name, archived: this.archived };
  }
  /**
   * Watches the file for saves made elsewhere. `armed` settles once the watch is in place; the
   * caller reads after it, so no save can land unseen between its read and the watch.
   */
  watchFile() {
    if (sharedCanvas(this.file.project)) {
      const timer = setInterval(() => {
        if (document.visibilityState === "visible" && !this.reading && !this.writing) void this.load(true);
      }, 1500);
      return { armed: Promise.resolve(), stop: () => clearInterval(timer) };
    }
    const owner = Symbol();
    const path = canvasPath(this.file);
    let active = true;
    const refresh = () => {
      if (active && canvasPath(this.file) === path) void this.load(true);
    };
    const arm = async () => {
      if (!active) return;
      watchedCanvases.set(owner, path);
      await updateCanvasWatch();
    };
    const changed = listen<string>("doc_changed", ({ payload }) => {
      if (payload === path) refresh();
    });
    // A reconnect may have missed saves while the server was out of reach.
    const reconnect = listen("live_state", ({ server }) => {
      if (server === serverOfPath(path)) void arm().then(refresh);
    });
    const armed = Promise.all([changed, reconnect]).then(arm);
    return {
      armed,
      stop: () => {
        active = false;
        watchedCanvases.delete(owner);
        void updateCanvasWatch();
        void changed.then(off => off());
        void reconnect.then(off => off());
      },
    };
  }
  async load(refresh = false): Promise<void> {
    if (this.reading) {
      if (refresh) {
        this.refreshAgain = true;
        return this.reading;
      }
      await this.reading;
      return this.load(false);
    }
    if (this.writing) {
      await this.writing;
      return this.load(refresh);
    }
    this.reading = this.read(refresh).finally(() => {
      this.reading = null;
      this.refreshIfQueued();
      this.release();
    });
    return this.reading;
  }
  reload(discardFocusedDraft: () => void) {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.discardingDraft = true;
    try {
      discardFocusedDraft();
    } finally {
      this.discardingDraft = false;
    }
    return this.load();
  }
  async synchronize() {
    if (this.snapshot.doc !== this.persisted || this.writing) await this.flush();
    while (this.reading) await this.reading;
    await this.load(true);
    if (this.snapshot.error || this.snapshot.conflict) throw Error(this.snapshot.error || "Canvas has unsaved conflicts.");
    if (this.snapshot.doc !== this.persisted) throw Error("Canvas changed during the command. Try again.");
  }
  private async read(refresh: boolean) {
    const key = this.key();
    const before = this.snapshot.doc;
    if (refresh) {
      if (before !== this.persisted || this.snapshot.conflict) return;
    } else this.loading = true;
    try {
      const result = await readCanvasWithPreview(this.args());
      const raw = result.content;
      const unchanged = refresh && before && await this.writer?.matches(raw);
      if (key !== this.key()) return;
      if (
        refresh &&
        (this.loading || this.writing || before !== this.snapshot.doc || before !== this.persisted)
      )
        return;
      const preview = result.preview ? readDocument(result.preview) : null;
      const previewOwner = preview ? result.owner : null;
      if (unchanged) {
        this.update({ preview, previewOwner, error: "" });
        return;
      }
      const doc = readDocument(raw);
      this.persisted = doc;
      this.writer?.dispose();
      this.writer = new CanvasSaveClient(raw, doc);
      this.chars = raw.length;
      this.history = [];
      this.future = [];
      this.group = null;
      this.conflictRevision = null;
      flushSync(() => this.update({ doc, preview, previewOwner, error: "", conflict: false, saving: false }));
    } catch (err) {
      if (key === this.key() && (!refresh || before === this.snapshot.doc)) this.update({ error: String(err) });
    } finally {
      if (!refresh) this.loading = false;
    }
  }
  private refreshIfQueued() {
    if (!this.refreshAgain) return;
    this.refreshAgain = false;
    void this.load(true);
  }
  groupInput(input: Element) {
    this.input = input;
    queueMicrotask(() => {
      if (this.input === input) this.input = null;
    });
  }
  change = (apply: (doc: Document) => Document, group?: string | Element) => {
    const old = this.snapshot.doc;
    if (!old || this.loading || this.discardingDraft) return;
    const doc = apply(old);
    if (old === doc) return;
    const key = group ?? this.input;
    const now = Date.now();
    if (!key || key !== this.group || now - this.groupedAt > 500) {
      this.history.push(old);
      if (this.history.length > 80) this.history.shift();
    }
    this.group = key;
    this.groupedAt = now;
    this.future = [];
    this.replace(doc);
  };
  async importLayers(page: string, parent: string | null, layers: Layer[]) {
    await this.checkedLayerEdit(doc => {
      if (!doc.pages.some(p => p.id === page) ||
          (parent && !doc.elements.some(l => l.id === parent && l.kind === "Frame" && l.page === page))) {
        throw Error("The import destination has been removed or moved.");
      }
      return { elements: [...doc.elements, ...layers], value: undefined };
    });
  }
  duplicate(id: string) {
    return this.checkedLayerEdit(doc => {
      const { elements, copies } = duplicateLayer(doc, { id });
      return { elements, value: copies[0].id };
    });
  }
  private async checkedLayerEdit<T>(edit: (doc: Document) => { elements: Layer[]; value: T }) {
    for (;;) {
      const doc = this.snapshot.doc;
      if (this.snapshot.preview) throw Error("Wait for the canvas preview to finish before editing layers.");
      if (this.loading || this.discardingDraft || !doc || !this.writer) throw Error("Reopen the canvas to edit its layers.");
      const { elements, value } = edit(doc);
      const next = { ...doc, elements };
      await checkCanvasImportSize(next, this.args());
      if (this.snapshot.doc !== doc) continue;
      if (this.snapshot.preview) throw Error("Wait for the canvas preview to finish before editing layers.");
      if (this.loading || this.discardingDraft || !this.writer) throw Error("Reopen the canvas to edit its layers.");
      this.change(() => next);
      return value;
    }
  }
  /** Whether undo, or redo, has a step to take. Safe to read at render: every history change also publishes a snapshot. */
  canTravel(redo: boolean) {
    return !this.loading && (redo ? this.future : this.history).length > 0;
  }
  travel(redo: boolean) {
    if (this.loading) return;
    const next = (redo ? this.future : this.history).pop();
    if (!next || !this.snapshot.doc) return;
    this.group = null;
    (redo ? this.history : this.future).push(this.snapshot.doc);
    this.replace(next);
    return true;
  }
  private replace(doc: Document) {
    clearTimeout(this.timer);
    this.update({ doc, preview: null, previewOwner: null, saving: !this.snapshot.conflict });
    if (!this.snapshot.conflict) this.timer = setTimeout(() => void this.flush(), 250);
  }
  async keepMine() {
    if (this.writing || this.loading || !this.snapshot.conflict) return;
    if (this.conflictRevision === null) {
      this.loading = true;
      try {
        this.conflictRevision = await readCanvas(this.args());
      } catch (err) {
        this.update({ error: String(err) });
        return;
      } finally {
        this.loading = false;
      }
    }
    await this.writer?.rebase(this.conflictRevision);
    this.persisted = null;
    this.conflictRevision = null;
    this.update({ conflict: false });
    await this.flush();
  }
  async flush() {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.writing) return this.writing;
    if (this.loading || this.snapshot.conflict) return;
    this.writing = this.saveChanges().finally(() => {
      this.writing = null;
      this.update({ saving: false });
      this.refreshIfQueued();
      this.release();
    });
    return this.writing;
  }
  /** Gives the agent a receipt only after the open canvas has caught up with disk. */
  async flushForAgent() {
    const pending = this.snapshot.doc !== this.persisted || !!this.writing;
    if (pending) await this.flush();
    if (this.snapshot.conflict) throw Error("Resolve the canvas save conflict in the editor and try again.");
    if (this.snapshot.error) throw Error(this.snapshot.error);
    if (!this.snapshot.doc || this.loading || this.snapshot.doc !== this.persisted)
      throw Error("The canvas is still loading or saving. Try again.");
    return pending ? "saved" as const : "clean" as const;
  }
  private async saveChanges() {
    this.update({ saving: true, error: "" });
    try {
      while (this.snapshot.doc && this.snapshot.doc !== this.persisted) {
        const doc = this.snapshot.doc;
        const key = this.key();
        try {
          await this.writer!.save(this.args(), doc);
        } catch (err) {
          if (key !== this.key()) continue;
          throw err;
        }
        this.persisted = doc;
      }
    } catch (err) {
      const error = String(err);
      if (error.includes("Canvas changed on disk")) {
        this.conflictRevision = null;
        this.update({ error, conflict: true });
        this.conflictRevision = await readCanvas(this.args()).catch(() => null);
      } else this.update({ error });
    }
  }
}

export function relocateCanvasDocument(file: CanvasFile, destination: CanvasFile, archived: boolean, restoring = false) {
  const session = open.get((restoring ? "archive:" : "") + canvasKey(file));
  if (!session) return;
  const focused = typeof document === "undefined" ? null : document.activeElement;
  if (focused && focused instanceof HTMLElement && focused.closest<HTMLElement>("[data-canvas-key]")?.dataset.canvasKey === canvasKey(file))
    focused.blur();
  session.relocate(destination, archived);
}

/**
 * Saves an open canvas's pending edits now rather than after the debounce, so an agent command
 * about to read the file sees them. A field still being typed in stays as it is: blurring it
 * would take the reader's focus every time an agent ran a command.
 */
export async function flushCanvasDocument(file: CanvasFile) {
  const session = open.get(canvasKey(file));
  if (!session) return { open: false };
  return { open: true, status: await session.flushForAgent() };
}

export function openCanvasDocument(file: CanvasFile) {
  const key = canvasKey(file);
  const current = open.get(key) ?? new CanvasSession(file);
  open.set(key, current);
  return current;
}

export function useCanvasDocument(file: CanvasFile) {
  const [session] = useState(() => openCanvasDocument(file));
  const snapshot = useSyncExternalStore(session.subscribe, session.get);
  useEffect(() => {
    let live = true;
    const watch = session.watchFile();
    const refresh = () => {
      if (document.visibilityState === "visible") void session.load(true);
      else if (session.get().saving) void session.flush();
    };
    type Change = { project: string; folder: string; canvas?: string; command?: { group: string } };
    const onChange = ({ payload, server }: { payload: Change; server: string }) => {
      if (!["move", "archive", "restore"].includes(payload.command?.group ?? "") && session.file.project === qualify(payload.project, server) && session.file.folder === payload.folder && session.file.name === payload.canvas)
        void session.load(true);
    };
    const off = listen<Change>("canvas_changed", onChange);
    const offPreview = listen<Change>("canvas_preview_changed", onChange);
    // One read, once every watch is in place. Read first, each watch arming then had to read
    // again for a save landing in between: a second full read of a 30MB canvas on every open (#400).
    // A parked canvas is already on screen; this read only compares. Arming asks every server
    // holding a watched canvas, so one slow or out of reach must not hold this canvas shut: past
    // a second it reads anyway, and compares again once the watch is in place.
    let readAt = 0;
    const first = () => {
      readAt = performance.now();
      if (live) void session.load(!!session.get().doc);
    };
    const late = setTimeout(first, 1000);
    void Promise.all([watch.armed, off, offPreview]).then(() => {
      clearTimeout(late);
      if (!readAt) first();
      else if (live) void session.load(true);
    });
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      live = false;
      watch.stop();
      void off.then(remove => remove());
      void offPreview.then(remove => remove());
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [session]);
  return { ...snapshot, session };
}
