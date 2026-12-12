import { useContext, useLayoutEffect, useEffect, useMemo, useRef, useState } from "react";
import type { Layer } from "./document";
import { sizingOf } from "./layoutModel";
import { compileReact, type CompileError } from "./reactCompile";
import { frameDocument, isFrameMessage } from "./reactFrameDocument";
import { FrameStatuses, type FrameStatus } from "./reactStatus";

const receivers = new Map<MessageEventSource, (message: MessageEvent) => void>();
function dispatch(event: MessageEvent) {
  if (event.source) receivers.get(event.source)?.(event);
}

export function describeCompileError(error: CompileError) {
  return error.line ? `Line ${error.line}${error.column ? ":" + error.column : ""}: ${error.message}` : error.message;
}

/**
 * Runs a React layer in an opaque-origin frame, so code from a canvas file can
 * reach neither Carbon's IPC nor its storage. Input reaches it only while `live`.
 */
export function ReactFrame({ layer, live, exit }: { layer: Layer; live: boolean; exit: () => void }) {
  const statuses = useContext(FrameStatuses);
  const hugWidth = sizingOf(layer, "width", undefined) === "hug";
  const hugHeight = sizingOf(layer, "height", undefined) === "hug";
  const compiled = useMemo(() => compileReact(layer.code ?? ""), [layer.code]);
  const srcdoc = useMemo(
    () => (compiled.ok ? frameDocument(compiled, layer.css ?? "", { width: hugWidth, height: hugHeight }) : null),
    [compiled, layer.css, hugWidth, hugHeight],
  );
  const frame = useRef<HTMLIFrameElement>(null);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const exitRef = useRef(exit);
  exitRef.current = exit;

  const report = useRef<{ document: string | null; status: FrameStatus } | null>(null);
  useLayoutEffect(() => {
    const error = compiled.ok ? null : describeCompileError(compiled.error);
    if (!report.current || report.current.document !== srcdoc || error !== null) {
      setSize(null);
      setFailure(error);
      report.current = { document: srcdoc, status: error ? { state: "failed", error } : { state: "loading" } };
    }
    const current = report.current;
    function publish(status: FrameStatus) {
      current.status = status;
      statuses?.set(layer.id, status);
    }
    publish(current.status);
    const source = frame.current?.contentWindow;
    const receive = (e: MessageEvent) => {
      if (!frame.current || e.source !== frame.current.contentWindow || !isFrameMessage(e.data)) return;
      const message = e.data;
      switch (message.type) {
        case "ready":
          if (current.status.state === "loading") publish({ state: "running" });
          break;
        case "size":
          setSize((prev) =>
            prev?.width === message.width && prev.height === message.height
              ? prev
              : { width: message.width, height: message.height },
          );
          break;
        case "error": {
          if (current.status.state === "failed") return;
          const text = message.message.slice(0, 2000) || "Unknown error";
          if (message.fatal) setFailure(text);
          publish(message.fatal ? { state: "failed", error: text } : { state: "running", error: text });
          break;
        }
        case "escape":
          if (frame.current.dataset.live === "true") exitRef.current();
          break;
      }
    };
    if (source) {
      receivers.set(source, receive);
      addEventListener("message", dispatch);
    }
    return () => {
      statuses?.set(layer.id, null);
      if (source) receivers.delete(source);
      if (!receivers.size) removeEventListener("message", dispatch);
    };
  }, [statuses, layer.id, compiled, srcdoc]);

  useEffect(() => {
    if (!live) return;
    if (!frame.current || failure) exitRef.current();
    else frame.current.focus();
  }, [live, srcdoc, failure]);

  const hugged = hugWidth || hugHeight;
  return (
    <>
      {srcdoc && (
        <iframe
          key={srcdoc}
          inert={!live || !!failure}
          ref={frame}
          className="ce-react-frame"
          title={layer.name}
          srcDoc={srcdoc}
          // No allow-same-origin: the frame keeps an opaque origin whatever the layer's code does.
          // WKWebView still hands it webkit.messageHandlers.ipc; Tauri refuses those posts for want of
          // the invoke key, which lives in the parent's context the frame cannot read.
          sandbox="allow-scripts allow-forms"
          referrerPolicy="no-referrer"
          tabIndex={live ? 0 : -1}
          data-live={live}
          hidden={hugged && !!failure}
          style={{
            width: hugWidth ? (size?.width ?? 0) : "100%",
            height: hugHeight ? (size?.height ?? 0) : "100%",
          }}
        />
      )}
      {failure && (
        <div className="ce-react-error" data-hug={hugged} role="status">
          {failure}
        </div>
      )}
    </>
  );
}
