import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { canvasKey, type CanvasFile } from "@/lib/canvasFile";
import { PenNib2Outline18 } from "@/components/icons/nucleo";
import { readCanvas } from "../canvasWire";
import { percent, resolve, type Document } from "../document";
import { readFirstPage } from "./firstPage";
import { boxOf, childrenOf } from "./doc";
import { LayerNode } from "./parts";
import { isHugePage } from "./primitive";

const reads = new Map<string, Promise<Document>>();

/** The saved document's first page, read once per edit: a dashboard refresh keeps every card's read. */
function readStill(file: CanvasFile, archived: boolean, modified: number) {
  const key = `${archived}:${canvasKey(file)}:${modified}`;
  let read = reads.get(key);
  if (!read) {
    read = readCanvas({ projectPath: file.project, folder: file.folder, name: file.name, archived }).then(readFirstPage);
    reads.set(key, read);
    read.catch(() => reads.delete(key));
    if (reads.size > 64) reads.delete(reads.keys().next().value!);
  }
  return read;
}

type Fit = { x: number; y: number; zoom: number };

/**
 * A canvas's first page, drawn still with the board's own layers and fitted into its card the way
 * the editor fits a page on open. A huge page draws only its top-left screen, as the editor opens it.
 */
export default function CanvasThumbnail({ file, archived, modified }: { file: CanvasFile; archived: boolean; modified: number }) {
  const [doc, setDoc] = useState<Document | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let current = true;
    readStill(file, archived, modified).then(
      (read) => {
        if (!current) return;
        setDoc(read);
        setFailed(false);
      },
      () => current && setFailed(true),
    );
    return () => { current = false; };
  }, [file.project, file.folder, file.name, archived, modified]);

  const page = doc?.pages[0];
  const { children, roots } = useMemo(() => {
    if (!doc || !page) return { children: new Map(), roots: [] };
    const children = childrenOf(doc, page.id);
    let roots = children.get(null) ?? [];
    if (isHugePage(doc, page.id)) {
      // A loop, not Math.min(...): a spread past ~65k arguments throws in WebKit.
      let left = Infinity, top = Infinity;
      for (const l of roots) {
        left = Math.min(left, l.x);
        top = Math.min(top, l.y);
      }
      roots = roots.filter((l) => {
        const b = boxOf(l);
        return b.x < left + 1600 && b.y < top + 1000 && b.x + b.width >= left && b.y + b.height >= top;
      });
    }
    return { children, roots };
  }, [doc, page]);

  const frame = useRef<HTMLDivElement>(null);
  const world = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState<Fit | null>(null);
  useLayoutEffect(() => {
    const box = frame.current, layers = world.current;
    if (!box || !layers || !roots.length) return;
    // Offsets ignore the transform, so the layers measure at full size whatever the fit.
    const measure = () => {
      let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
      for (const node of layers.children as HTMLCollectionOf<HTMLElement>) {
        left = Math.min(left, node.offsetLeft);
        top = Math.min(top, node.offsetTop);
        right = Math.max(right, node.offsetLeft + node.offsetWidth);
        bottom = Math.max(bottom, node.offsetTop + node.offsetHeight);
      }
      const width = box.clientWidth, height = box.clientHeight;
      if (left === Infinity || !width || !height) return;
      const pad = Math.min(width, height) * 0.08;
      const w = Math.max(1, right - left), h = Math.max(1, bottom - top);
      const zoom = Math.min((width - 2 * pad) / w, (height - 2 * pad) / h, 1);
      setFit({ zoom, x: (width - w * zoom) / 2 - left * zoom, y: (height - h * zoom) / 2 - top * zoom });
    };
    measure();
    const resized = new ResizeObserver(measure);
    resized.observe(box);
    let live = true;
    void document.fonts.ready.then(() => live && measure());
    return () => { live = false; resized.disconnect(); };
  }, [roots]);

  if (failed || !doc || !page) return <PenNib2Outline18 className="size-6 text-muted-foreground/35" />;
  const background = `color-mix(in srgb, ${resolve(page.background, doc.tokens)} ${percent(resolve(page.opacity ?? "100%", doc.tokens))}, transparent)`;
  return (
    <div ref={frame} inert className="pointer-events-none absolute inset-0 grid place-items-center overflow-hidden" style={{ background }}>
      {roots.length ? (
        <div ref={world} className="cs-layers" style={{
          transformOrigin: "0 0",
          transform: fit ? `translate(${fit.x}px, ${fit.y}px) scale(${fit.zoom})` : undefined,
          visibility: fit ? undefined : "hidden",
          "--canvas-zoom": fit?.zoom ?? 1,
        } as CSSProperties}>
          {roots.map((layer) => <LayerNode key={layer.id} layer={layer} doc={doc} childMap={children} editing={null} />)}
        </div>
      ) : <PenNib2Outline18 className="size-6 text-muted-foreground/35" />}
    </div>
  );
}
