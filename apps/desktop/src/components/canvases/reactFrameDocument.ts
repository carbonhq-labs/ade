import { runtime, tailwind } from "virtual:react-frame-runtime";
import { packageUrl, type Compiled } from "./reactCompile";

export type Hug = { width: boolean; height: boolean };

/** What a frame says back. Checked against the sending window before it is trusted. */
export type FrameMessage =
  | { carbonReact: true; type: "ready" | "escape" }
  | { carbonReact: true; type: "error"; message: string; fatal?: boolean }
  | { carbonReact: true; type: "size"; width: number; height: number };

const inline = (source: string) => "<script>" + source.replace(/<\/script/gi, "<\\/script") + "</script>";

/**
 * The `srcdoc` for a compiled component. Every user string rides in the JSON config,
 * so nothing the layer holds is ever parsed as markup.
 */
export function frameDocument(compiled: Extract<Compiled, { ok: true }>, css: string, hug: Hug) {
  const config = {
    js: compiled.js,
    packages: Object.fromEntries(compiled.packages.map((p) => [p, packageUrl(p)])),
    stylesheets: compiled.stylesheets,
    css,
    hug,
  };
  const base =
    "html,body{margin:0;width:100%;height:100%;background:transparent}" +
    `body{overflow:${hug.width || hug.height ? "hidden" : "auto"}}` +
    `#root{width:${hug.width ? "max-content" : "100%"};height:${hug.height ? "max-content" : "100%"}}`;
  return (
    '<!doctype html><html><head><meta charset="utf-8">' +
    '<script type="application/json" id="carbon-react-config">' +
    JSON.stringify(config).replace(/</g, "\\u003c") +
    "</script>" +
    inline(tailwind) +
    "<style>" + base + "</style>" +
    '</head><body><div id="root"></div>' +
    inline(runtime) +
    "</body></html>"
  );
}

export function isFrameMessage(data: unknown): data is FrameMessage {
  if (!data || typeof data !== "object" || !("carbonReact" in data) || data.carbonReact !== true || !("type" in data)) return false;
  if (data.type === "size") return "width" in data && typeof data.width === "number" && Number.isFinite(data.width) && data.width >= 0 &&
    "height" in data && typeof data.height === "number" && Number.isFinite(data.height) && data.height >= 0;
  if (data.type === "error") return "message" in data && typeof data.message === "string" && (!("fatal" in data) || typeof data.fatal === "boolean");
  return data.type === "escape" || data.type === "ready";
}
