import { readDocument, type Document } from "../document";

/// The saved canvas with only its first page's layers: all a dashboard card draws. Layers name
/// nothing beyond their parent, which shares their page, so the rest can go.
export function firstPage(raw: string): Document {
  const doc = readDocument(raw);
  const page = doc.pages[0]?.id;
  return { ...doc, elements: doc.elements.filter((l) => l.page === page) };
}

let worker: Worker | null | undefined;
let next = 0;
const waiting = new Map<number, { raw: string; resolve: (doc: Document) => void; reject: (error: Error) => void }>();

/// `firstPage` off the main thread: parsing a 30MB canvas there froze the dashboard for its
/// length, once per card (#400). Falls back to the main thread where no worker can start.
export function readFirstPage(raw: string): Promise<Document> {
  if (worker === undefined) {
    try {
      worker = new Worker(new URL("./firstPage.worker.ts", import.meta.url), { type: "module" });
      worker.onmessage = ({ data }: MessageEvent<{ id: number; doc?: Document; error?: string }>) => {
        const call = waiting.get(data.id);
        waiting.delete(data.id);
        if (data.error !== undefined) call?.reject(Error(data.error));
        else call?.resolve(data.doc!);
      };
      // A worker that fails to load or dies hands what it held back to the main thread, rather
      // than leaving those cards failed until their canvas next changes.
      worker.onerror = () => {
        const held = [...waiting.values()];
        waiting.clear();
        worker = null;
        for (const call of held) {
          try {
            call.resolve(firstPage(call.raw));
          } catch (e) {
            call.reject(e instanceof Error ? e : Error(String(e)));
          }
        }
      };
    } catch {
      worker = null;
    }
  }
  if (!worker) return Promise.resolve().then(() => firstPage(raw));
  const id = ++next;
  return new Promise((resolve, reject) => {
    waiting.set(id, { raw, resolve, reject });
    worker!.postMessage({ id, raw });
  });
}
